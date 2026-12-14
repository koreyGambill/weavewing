import type { LegendListRef } from "@legendapp/list/react-native";
import { MessageId } from "@weave/contracts";
import { act, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vite-plus/test";

import type { ThreadFeedEntry, ThreadFeedMessage } from "../../lib/threadActivity";
import type { ThreadHistoryLoadOutcome } from "./threadHistoryPrefetch";
import { PROMPT_SEARCH_PAGES, usePreviousPromptNavigation } from "./usePreviousPromptNavigation";

const VIEWPORT = 1_000;
const ROW = 500;

function entry(id: string, role: "user" | "assistant"): ThreadFeedEntry {
  return {
    type: "message",
    id,
    createdAt: "2026-12-01T00:00:00.000Z",
    message: {
      id: MessageId.make(id),
      role,
      text: `${role} ${id}`,
      attachments: [],
      runId: null,
      streaming: false,
    } as unknown as ThreadFeedMessage,
  };
}

const turn = (n: number) => [entry(`u${n}`, "user"), entry(`a${n}`, "assistant")];

interface World {
  readonly threadKey: string;
  readonly feed: ReadonlyArray<ThreadFeedEntry>;
  readonly hasMoreHistory: boolean;
  readonly historyCursor: string | null;
  readonly loading: boolean;
  readonly pendingJumpId: MessageId | null;
}

/** One thread's feed, history state and list geometry, with rows ROW tall. */
function world(initial: Partial<World>) {
  let state: World = {
    threadKey: "t1",
    feed: [],
    hasMoreHistory: false,
    historyCursor: null,
    loading: false,
    pendingJumpId: null,
    ...initial,
  };
  const listeners = new Set<() => void>();
  const set = (next: Partial<World>) => {
    state = { ...state, ...next };
    for (const listener of listeners) listener();
  };
  let viewportStart = 0;
  const positionByKey = (key: string) => {
    const index = state.feed.findIndex((item) => item.id === key);
    return index < 0 ? undefined : index * ROW;
  };
  const list = {
    anchorVisibleContent: () => {
      const first = state.feed[Math.max(0, Math.floor(viewportStart / ROW))];
      if (!first) return undefined;
      return { key: first.id, offset: viewportStart - positionByKey(first.id)! };
    },
    getState: () => ({ positionByKey, scrollLength: VIEWPORT }),
  } as unknown as LegendListRef;
  const pending: Array<(apply: () => ThreadHistoryLoadOutcome) => void> = [];
  const onLoadEarlier = vi.fn(
    () =>
      new Promise<ThreadHistoryLoadOutcome>((resolve) => {
        set({ loading: true });
        pending.push((apply) => resolve(apply()));
      }),
  );
  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    get: () => state,
    set,
    list,
    onLoadEarlier,
    /** Puts a prompt on the reading line, as a landed jump does, off by `rounding`. */
    land(id: string, rounding = 0) {
      viewportStart = positionByKey(id)! - VIEWPORT * 0.2 + rounding;
    },
    scrollTo(start: number) {
      viewportStart = start;
    },
    /** Older entries arrive above; the list keeps the same content in view. */
    async finishPage(older: ReadonlyArray<ThreadFeedEntry>, next: Partial<World> = {}) {
      await act(async () => {
        pending.shift()?.(() => {
          viewportStart += older.length * ROW;
          set({ feed: [...older, ...state.feed], loading: false, ...next });
          return "loaded";
        });
      });
    },
    async failPage() {
      await act(async () => {
        pending.shift()?.(() => {
          set({ loading: false });
          return "failed";
        });
      });
    },
  };
}

function render(model: ReturnType<typeof world>) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const requestJump = vi.fn((id: MessageId) => model.set({ pendingJumpId: id }));
  const announce = vi.fn();
  let latest: ReturnType<typeof usePreviousPromptNavigation> | null = null;
  function Host() {
    const state = useSyncExternalStore(model.subscribe, model.get);
    latest = usePreviousPromptNavigation({
      threadKey: state.threadKey,
      feed: state.feed,
      listRef: { current: model.list },
      history: {
        hasMoreHistory: state.hasMoreHistory,
        historyCursor: state.historyCursor,
        loading: state.loading,
        error: null,
        onLoadEarlier: model.onLoadEarlier,
        onLoadThrough: () => {},
      },
      pendingJumpId: state.pendingJumpId,
      requestJump,
      announce,
    });
    return <span data-mode={latest.mode} />;
  }
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() => root.render(<Host />));
  return {
    requestJump,
    announce,
    nav: () => latest!,
    mode: () => container.querySelector("[data-mode]")?.getAttribute("data-mode"),
    tap() {
      act(() => latest!.goToPrevious());
    },
    /** The jump lands: the prompt sits on the reading line and the jump ends. */
    landJump(rounding = 0) {
      const id = model.get().pendingJumpId;
      if (id === null) throw new Error("No jump in flight");
      model.land(id, rounding);
      act(() => model.set({ pendingJumpId: null }));
    },
    [Symbol.dispose]() {
      act(() => root.unmount());
    },
  };
}

describe("usePreviousPromptNavigation", () => {
  it("walks back prompt by prompt, whichever way the landed position rounds", () => {
    const model = world({ feed: [...turn(1), ...turn(2), ...turn(3), entry("a3b", "assistant")] });
    model.scrollTo(7 * ROW - VIEWPORT * 0.2);
    using view = render(model);

    view.tap();
    view.landJump(0.4);
    view.tap();
    view.landJump(-0.4);
    view.tap();
    view.landJump(0.6);
    expect(view.requestJump.mock.calls.map(([id]) => id)).toEqual(["u3", "u2", "u1"]);

    view.tap();
    expect(view.requestJump).toHaveBeenCalledTimes(3);
    expect(view.mode()).toBe("start");
    expect(view.announce).toHaveBeenCalledWith("No earlier prompts in this thread.");
  });

  it("keeps walking when taps arrive before the previous jump lands", () => {
    const model = world({ feed: [...turn(1), ...turn(2), ...turn(3)] });
    model.scrollTo(5 * ROW - VIEWPORT * 0.2);
    using view = render(model);
    view.tap();
    view.tap();
    view.tap();
    expect(view.requestJump.mock.calls.map(([id]) => id)).toEqual(["u3", "u2", "u1"]);
  });

  it("loads an older page when no earlier prompt is loaded, then jumps to it", async () => {
    const model = world({ feed: turn(5), hasMoreHistory: true, historyCursor: "c5" });
    model.land("u5");
    using view = render(model);

    view.tap();
    expect(view.mode()).toBe("searching");
    expect(model.onLoadEarlier).toHaveBeenCalledTimes(1);
    view.tap();
    expect(model.onLoadEarlier).toHaveBeenCalledTimes(1);

    await model.finishPage(turn(4), { historyCursor: "c4" });
    expect(view.requestJump).toHaveBeenCalledWith("u4");
    expect(view.mode()).toBe("idle");
  });

  it("stops after a bounded number of pages and continues from there on the next tap", async () => {
    const model = world({ feed: turn(5), hasMoreHistory: true, historyCursor: "c0" });
    model.land("u5");
    using view = render(model);

    view.tap();
    for (let page = 1; page <= PROMPT_SEARCH_PAGES; page += 1) {
      await model.finishPage([entry(`tool${page}`, "assistant")], { historyCursor: `c${page}` });
    }
    expect(model.onLoadEarlier).toHaveBeenCalledTimes(PROMPT_SEARCH_PAGES);
    expect(view.mode()).toBe("exhausted");
    expect(view.announce).toHaveBeenCalledWith(
      "No prompt in the pages just loaded. Tap again to keep looking.",
    );
    expect(view.announce).not.toHaveBeenCalledWith("No earlier prompts in this thread.");

    view.tap();
    expect(model.onLoadEarlier).toHaveBeenCalledTimes(PROMPT_SEARCH_PAGES + 1);
    await model.finishPage(turn(2), { historyCursor: "c9" });
    expect(view.requestJump).toHaveBeenCalledWith("u2");
  });

  it("offers retry on the button after a failed page", async () => {
    const model = world({ feed: turn(5), hasMoreHistory: true, historyCursor: "c5" });
    model.land("u5");
    using view = render(model);

    view.tap();
    await model.failPage();
    expect(view.mode()).toBe("failed");
    expect(view.announce).toHaveBeenCalledWith("Couldn't load earlier prompts. Tap to retry.");

    view.tap();
    expect(model.onLoadEarlier).toHaveBeenCalledTimes(2);
    await model.finishPage(turn(4), { historyCursor: "c4" });
    expect(view.requestJump).toHaveBeenCalledWith("u4");
  });

  it("drops a search when the thread changes before its page arrives", async () => {
    const model = world({ feed: turn(5), hasMoreHistory: true, historyCursor: "c5" });
    model.land("u5");
    using view = render(model);
    view.tap();

    act(() => model.set({ threadKey: "t2", feed: turn(9), hasMoreHistory: false }));
    await model.finishPage(turn(4));
    expect(view.requestJump).not.toHaveBeenCalled();
    expect(view.mode()).toBe("idle");
  });

  it("hides when there is no prompt and no more history", () => {
    using view = render(world({ feed: [entry("a1", "assistant")] }));
    expect(view.nav().available).toBe(false);
  });

  it("loads earlier prompts into the list without jumping", async () => {
    const model = world({ feed: turn(5), hasMoreHistory: true, historyCursor: "c5" });
    using view = render(model);
    expect(view.nav().prompts.map((prompt) => prompt.id)).toEqual(["u5"]);

    act(() => view.nav().loadEarlierPrompts?.());
    expect(view.nav().listStatus).toBe("loading");
    await model.finishPage(turn(4), { historyCursor: "c4" });
    expect(view.nav().prompts.map((prompt) => prompt.id)).toEqual(["u5", "u4"]);
    expect(view.nav().listStatus).toBe("idle");
    expect(view.requestJump).not.toHaveBeenCalled();
  });
});
