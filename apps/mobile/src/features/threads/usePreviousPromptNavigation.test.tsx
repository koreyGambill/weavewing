import type { LegendListRef } from "@legendapp/list/react-native";
import { MessageId } from "@weave/contracts";
import { act, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vite-plus/test";

import type { ThreadFeedEntry, ThreadFeedMessage } from "../../lib/threadActivity";
import type { ThreadHistoryLoadOutcome } from "./threadHistoryPrefetch";
import { PROMPT_SEARCH_PAGES, usePreviousPromptNavigation } from "./usePreviousPromptNavigation";

function entry(
  id: string,
  role: "user" | "assistant",
  height = 300,
): ThreadFeedEntry & {
  height: number;
} {
  return {
    type: "message",
    id,
    createdAt: "2026-12-01T00:00:00.000Z",
    height,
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

const turn = (n: number, promptHeight = 60, replyHeight = 700) => [
  entry(`u${n}`, "user", promptHeight),
  entry(`a${n}`, "assistant", replyHeight),
];

/** Insets and header as LegendList sees them on one platform. */
interface Geometry {
  readonly scrollLength: number;
  /** Native top content inset (iOS automatic insets); 0 on Android. */
  readonly leadingInset: number;
  /** Bottom inset the composer adds. */
  readonly trailingInset: number;
  /** List padding plus header height, before the first row. */
  readonly startOffset: number;
  /** Top height a bar covers; the hook's `coveredTop`. */
  readonly coveredTop: number;
}

const ANDROID: Geometry = {
  scrollLength: 800,
  leadingInset: 0,
  trailingInset: 160,
  startOffset: 152,
  coveredTop: 96,
};
const IOS: Geometry = {
  scrollLength: 844,
  leadingInset: 100,
  trailingInset: 120,
  startOffset: 56,
  coveredTop: 100,
};

interface World {
  readonly threadKey: string;
  readonly feed: ReadonlyArray<ThreadFeedEntry & { height?: number }>;
  readonly hasMoreHistory: boolean;
  readonly historyCursor: string | null;
  readonly loading: boolean;
  readonly pendingJumpId: MessageId | null;
}

/**
 * One thread's feed, history state and a LegendList model: variable row heights,
 * `scrollToIndex({ viewPosition: 0.2 })` landing, top clamping and `anchorVisibleContent`.
 */
function world(initial: Partial<World>, geometry: Geometry = ANDROID) {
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
  const heightOf = (index: number) => state.feed[index]?.height ?? 300;
  const positionAt = (index: number) => {
    let top = 0;
    for (let i = 0; i < index; i += 1) top += heightOf(i);
    return top;
  };
  const totalSize = () => positionAt(state.feed.length);
  const indexOf = (key: string) => state.feed.findIndex((item) => item.id === key);
  const positionByKey = (key: string) => {
    const index = indexOf(key);
    return index < 0 ? undefined : positionAt(index);
  };
  const clamp = (scroll: number) =>
    Math.min(
      Math.max(scroll, -geometry.leadingInset),
      Math.max(
        -geometry.leadingInset,
        geometry.startOffset + totalSize() + geometry.trailingInset - geometry.scrollLength,
      ),
    );
  let scroll = clamp(Number.MAX_SAFE_INTEGER);
  const list = {
    anchorVisibleContent: () => {
      const viewportStart = scroll - geometry.startOffset;
      const index = state.feed.findIndex((_, i) => positionAt(i) + heightOf(i) > viewportStart);
      if (index < 0) return undefined;
      return { key: state.feed[index]!.id, offset: viewportStart - positionAt(index) };
    },
    getState: () => ({ positionByKey, scrollLength: geometry.scrollLength }),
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
    geometry,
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
    /** Where `scrollToIndex({ index, viewPosition: 0.2 })` leaves the list. */
    landOn(id: string) {
      const index = indexOf(id);
      const available =
        geometry.scrollLength - geometry.leadingInset - geometry.trailingInset - heightOf(index);
      scroll = clamp(
        positionAt(index) + geometry.startOffset - geometry.leadingInset - 0.2 * available,
      );
    },
    /** Scrolls so a row's top sits `below` points under the visible top. */
    scrollRowTo(id: string, below: number) {
      scroll = clamp(positionAt(indexOf(id)) + geometry.startOffset - geometry.coveredTop - below);
    },
    /** Older entries arrive above; the list keeps the same content in view. */
    async finishPage(
      older: ReadonlyArray<ThreadFeedEntry & { height?: number }>,
      next: Partial<World> = {},
      outcome: ThreadHistoryLoadOutcome = "loaded",
    ) {
      await act(async () => {
        pending.shift()?.(() => {
          const before = totalSize();
          set({ feed: [...older, ...state.feed], loading: false, ...next });
          scroll += totalSize() - before;
          return outcome;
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

function render(
  model: ReturnType<typeof world>,
  coveredBottom = () => model.geometry.trailingInset,
) {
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
        connected: true,
        onLoadEarlier: model.onLoadEarlier,
        onLoadThrough: async () => "skipped",
        onStopLoad: () => {},
      },
      pendingJumpId: state.pendingJumpId,
      coveredTop: model.geometry.coveredTop,
      coveredBottom,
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
    jumps: () => requestJump.mock.calls.map(([id]) => id),
    tap() {
      act(() => latest!.goToPrevious());
    },
    /** ThreadFeed lands the jump with LegendList's own placement, then the jump ends. */
    landJump() {
      const id = model.get().pendingJumpId;
      if (id === null) throw new Error("No jump in flight");
      model.landOn(id);
      act(() => model.set({ pendingJumpId: null }));
    },
    [Symbol.dispose]() {
      act(() => root.unmount());
    },
  };
}

describe("usePreviousPromptNavigation", () => {
  it("finds a prompt covered by a growing composer without another scroll", () => {
    const model = world({ feed: [...turn(1), ...turn(2, 60, 1000)] }, IOS);
    let inset = IOS.trailingInset;
    using view = render(model, () => inset);
    model.scrollRowTo("u2", IOS.scrollLength - IOS.leadingInset - inset - 50);
    using reads = vi.spyOn(model.list, "getState");
    act(() => view.nav().updateViewport(false));
    expect(reads).toHaveBeenCalledTimes(1);
    expect(view.nav().hasNext).toBe(false);
    inset += 100;
    act(() => view.nav().updateViewport(false));
    expect(view.nav().hasNext).toBe(true);
    act(() => view.nav().goToNext());
    expect(view.jumps()).toEqual(["u2"]);
  });

  it.each([IOS, ANDROID])(
    "jumps to the first prompt below the visible chat, with $leadingInset top inset",
    (geometry) => {
      const model = world({ feed: [...turn(1), ...turn(2), ...turn(3), ...turn(4)] }, geometry);
      using view = render(model);
      const visible = geometry.scrollLength - geometry.leadingInset - geometry.trailingInset;
      model.scrollRowTo("u2", visible + 16);
      act(() => view.nav().updateViewport(false));
      expect(view.nav().hasNext).toBe(true);
      act(() => view.nav().goToNext());
      expect(view.jumps()).toEqual(["u2"]);
      view.landJump();
      act(() => view.nav().goToNext());
      expect(view.jumps()).toEqual(["u2", "u3"]);
      view.landJump();
      view.tap();
      expect(view.jumps().at(-1)).toBe("u2");
      expect(model.onLoadEarlier).not.toHaveBeenCalled();
    },
  );

  it("skips visible prompts and hides Next in the last reply, even above the end", () => {
    const model = world({ feed: [...turn(1), ...turn(2), ...turn(3, 60, 1700)] }, IOS);
    using view = render(model);
    model.scrollRowTo("u2", 100);
    act(() => view.nav().updateViewport(false));
    act(() => view.nav().goToNext());
    expect(view.jumps()).toEqual(["u3"]);
    view.landJump();
    act(() => view.nav().updateViewport(false));
    expect(view.nav().hasNext).toBe(false);
    act(() => view.nav().goToNext());
    expect(view.jumps()).toEqual(["u3"]);
  });

  it.each([
    { platform: "Android", geometry: ANDROID },
    { platform: "iOS", geometry: IOS },
  ])("walks every prompt once with mixed heights on $platform", ({ geometry }) => {
    const feed = [
      ...turn(1, 60, 900),
      ...turn(2, 420, 200),
      entry("u3", "user", 48),
      ...turn(4, 52, 60),
      ...turn(5, 300, 1_400),
    ];
    using view = render(world({ feed }, geometry));

    for (let step = 0; step < 6; step += 1) {
      view.tap();
      if (view.nav().mode === "start") break;
      view.landJump();
    }
    // The first tap is from the end, where u5 starts above the visible top.
    expect(view.jumps()).toEqual(["u5", "u4", "u3", "u2", "u1"]);
    expect(view.mode()).toBe("start");
    expect(view.announce).toHaveBeenCalledWith("No earlier prompts in this thread.");
  });

  it("searches older history after a jump clamps the oldest prompt to the top", async () => {
    const model = world({ feed: turn(5), hasMoreHistory: true, historyCursor: "c5" });
    using view = render(model);
    view.tap();
    view.landJump();
    expect(view.jumps()).toEqual(["u5"]);

    view.tap();
    expect(view.jumps()).toEqual(["u5"]);
    expect(view.mode()).toBe("searching");
    expect(model.onLoadEarlier).toHaveBeenCalledTimes(1);
    await model.finishPage(turn(4), { historyCursor: "c4" });
    expect(view.jumps()).toEqual(["u5", "u4"]);
  });

  it("after the reader scrolls, starts from the prompt cut off under the bar", () => {
    const model = world({ feed: [...turn(1), ...turn(2), ...turn(3)] }, IOS);
    using view = render(model);
    view.tap();
    view.landJump();

    // u2's top sits 20 points under the bar: it is cut off, so it is next.
    model.scrollRowTo("u2", -20);
    act(() => view.nav().resetPosition());
    view.tap();
    expect(view.jumps()).toEqual(["u3", "u2"]);

    // u1 fully in view below the visible top is not "previous"; nothing above it is.
    view.landJump();
    model.scrollRowTo("u1", 10);
    act(() => view.nav().resetPosition());
    view.tap();
    expect(view.jumps()).toEqual(["u3", "u2"]);
    expect(view.mode()).toBe("start");
  });

  it("keeps walking when taps arrive before the previous jump lands", () => {
    using view = render(world({ feed: [...turn(1), ...turn(2), ...turn(3)] }));
    view.tap();
    view.tap();
    view.tap();
    expect(view.jumps()).toEqual(["u3", "u2", "u1"]);
  });

  it("waits while a jump to a message that has not loaded is still loading", () => {
    const model = world({
      feed: turn(5),
      hasMoreHistory: true,
      historyCursor: "c5",
      pendingJumpId: MessageId.make("found-in-search"),
    });
    using view = render(model);
    expect(view.mode()).toBe("searching");
    view.tap();
    expect(view.requestJump).not.toHaveBeenCalled();
    expect(model.onLoadEarlier).not.toHaveBeenCalled();
  });

  it("stops after a bounded number of pages and continues from there on the next tap", async () => {
    const model = world({ feed: turn(5), hasMoreHistory: true, historyCursor: "c0" });
    using view = render(model);
    view.tap();
    view.landJump();

    view.tap();
    expect(view.nav().searching).toBe(true);
    for (let page = 1; page <= PROMPT_SEARCH_PAGES; page += 1) {
      await model.finishPage([entry(`tool${page}`, "assistant")], { historyCursor: `c${page}` });
    }
    expect(model.onLoadEarlier).toHaveBeenCalledTimes(PROMPT_SEARCH_PAGES);
    expect(view.mode()).toBe("exhausted");
    expect(view.nav().searching).toBe(false);
    expect(view.announce).not.toHaveBeenCalledWith("No earlier prompts in this thread.");

    view.tap();
    expect(model.onLoadEarlier).toHaveBeenCalledTimes(PROMPT_SEARCH_PAGES + 1);
    await model.finishPage(turn(2), { historyCursor: "c9" });
    expect(view.jumps()).toEqual(["u5", "u2"]);
  });

  it("does not count a busy answer as a page and stops on a skipped one", async () => {
    const model = world({ feed: turn(5), hasMoreHistory: true, historyCursor: "c0" });
    using view = render(model);
    view.tap();
    view.landJump();
    view.tap();
    await model.finishPage([], {}, "busy");
    for (let page = 1; page <= PROMPT_SEARCH_PAGES; page += 1) {
      await model.finishPage([entry(`tool${page}`, "assistant")], { historyCursor: `c${page}` });
    }
    expect(model.onLoadEarlier).toHaveBeenCalledTimes(PROMPT_SEARCH_PAGES + 1);

    view.tap();
    await model.finishPage([], {}, "skipped");
    expect(model.onLoadEarlier).toHaveBeenCalledTimes(PROMPT_SEARCH_PAGES + 2);
    expect(view.mode()).toBe("exhausted");
  });

  it("offers retry on the button after a failed page", async () => {
    const model = world({ feed: turn(5), hasMoreHistory: true, historyCursor: "c5" });
    using view = render(model);
    view.tap();
    view.landJump();
    view.tap();
    await model.failPage();
    expect(view.mode()).toBe("failed");
    expect(view.announce).toHaveBeenCalledWith("Couldn't load earlier prompts. Tap to retry.");

    view.tap();
    expect(model.onLoadEarlier).toHaveBeenCalledTimes(2);
    await model.finishPage(turn(4), { historyCursor: "c4" });
    expect(view.jumps()).toEqual(["u5", "u4"]);
  });

  it("clears a failed or exhausted search when the reader scrolls or goes to the end", async () => {
    const model = world({ feed: [...turn(3), ...turn(5)], hasMoreHistory: true });
    using view = render(model);
    view.tap();
    view.landJump();
    view.tap();
    view.landJump();
    view.tap();
    await model.failPage();
    expect(view.mode()).toBe("failed");

    act(() => view.nav().resetPosition());
    expect(view.mode()).toBe("idle");
    model.landOn("a5");
    view.tap();
    expect(view.jumps()).toEqual(["u5", "u3", "u5"]);
  });

  it("drops a search when a reconnect replaces the window it started from", async () => {
    const model = world({ feed: turn(5), hasMoreHistory: true, historyCursor: "c5" });
    using view = render(model);
    view.tap();
    view.landJump();
    view.tap();
    act(() => model.set({ feed: [...turn(8), ...turn(9)], loading: false }));
    await model.finishPage(turn(4));
    expect(view.jumps()).toEqual(["u5"]);
    expect(view.mode()).toBe("idle");
  });

  it("drops a search when the thread changes before its page arrives", async () => {
    const model = world({ feed: turn(5), hasMoreHistory: true, historyCursor: "c5" });
    using view = render(model);
    view.tap();
    view.landJump();
    view.tap();
    act(() => model.set({ threadKey: "t2", feed: turn(9), hasMoreHistory: false }));
    await model.finishPage(turn(4));
    expect(view.jumps()).toEqual(["u5"]);
    expect(view.mode()).toBe("idle");
  });

  it("hides when there is no prompt and no more history", () => {
    using view = render(world({ feed: [entry("a1", "assistant")] }));
    expect(view.nav().available).toBe(false);
  });

  it("loads earlier prompts into the list, and a pick from the list ends that load", async () => {
    const model = world({ feed: turn(5), hasMoreHistory: true, historyCursor: "c5" });
    using view = render(model);
    act(() => view.nav().openList());
    act(() => view.nav().loadEarlierPrompts?.());
    expect(view.nav().listStatus).toBe("loading");
    expect(view.nav().searching).toBe(true);
    await model.finishPage(turn(4), { historyCursor: "c4" });
    expect(view.nav().prompts.map((prompt) => prompt.id)).toEqual(["u5", "u4"]);
    expect(view.nav().listStatus).toBe("idle");
    expect(view.requestJump).not.toHaveBeenCalled();

    act(() => view.nav().loadEarlierPrompts?.());
    act(() => view.nav().jumpTo(MessageId.make("u5")));
    expect(view.nav().listOpen).toBe(false);
    expect(view.nav().searching).toBe(false);
    await model.finishPage(turn(3), { historyCursor: "c3" });
    expect(view.jumps()).toEqual(["u5"]);
  });

  it("closes the list on a thread switch", () => {
    const model = world({ feed: turn(5) });
    using view = render(model);
    act(() => view.nav().openList());
    act(() => model.set({ threadKey: "t2" }));
    expect(view.nav().listOpen).toBe(false);
  });
});
