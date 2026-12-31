import type { LegendListRef } from "@legendapp/list/react-native";
import { act, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vite-plus/test";

import type { ThreadHistoryLoadOutcome } from "./threadHistoryPrefetch";
import { useThreadHistoryPrefetch, type ThreadHistoryControls } from "./useThreadHistoryPrefetch";

const VIEWPORT = 800;

interface HistoryState {
  readonly hasMoreHistory: boolean;
  readonly historyCursor: string | null;
  readonly loading: boolean;
  readonly error: string | null;
}

/**
 * Stands in for one thread's shared history atom: a load commits its new state
 * before its promise settles, as the client runtime does.
 */
function historyStore(initial: HistoryState) {
  let state = initial;
  const listeners = new Set<() => void>();
  const set = (next: Partial<HistoryState>) => {
    state = { ...state, ...next };
    for (const listener of listeners) listener();
  };
  const pending: Array<
    (next: { state: Partial<HistoryState>; outcome: ThreadHistoryLoadOutcome }) => void
  > = [];
  const onLoadEarlier = vi.fn(
    () =>
      new Promise<ThreadHistoryLoadOutcome>((resolve) => {
        set({ loading: true, error: null });
        pending.push(({ state: next, outcome }) => {
          set({ loading: false, ...next });
          resolve(outcome);
        });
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
    onLoadEarlier,
    async finish(next: Partial<HistoryState>, outcome: ThreadHistoryLoadOutcome = "loaded") {
      await act(async () => {
        pending.shift()?.({ state: next, outcome });
      });
    },
  };
}

function fakeList() {
  const list = { scroll: 0, scrollLength: VIEWPORT };
  const ref = {
    current: { getState: () => ({ ...list }) } as unknown as LegendListRef,
  };
  return { list, ref };
}

type Store = ReturnType<typeof historyStore>;

function Host(props: {
  readonly threadKey: string;
  readonly store: Store | null;
  readonly listRef: { current: LegendListRef | null };
  readonly ready: boolean;
  readonly suspended: boolean;
  readonly topInset: number;
  readonly warmUp: boolean;
  readonly connected: boolean;
  readonly onPrefetch: (prefetch: ReturnType<typeof useThreadHistoryPrefetch>) => void;
}) {
  const store = props.store;
  const history = useSyncExternalStore(
    store?.subscribe ?? (() => () => {}),
    store?.get ?? (() => null),
  );
  const controls: ThreadHistoryControls | undefined =
    store && history
      ? {
          ...history,
          connected: props.connected,
          onLoadEarlier: store.onLoadEarlier,
          onLoadThrough: async () => "skipped",
          onStopLoad: () => {},
        }
      : undefined;
  const prefetch = useThreadHistoryPrefetch({
    threadKey: props.threadKey,
    controls,
    listRef: props.listRef,
    ready: props.ready,
    suspended: props.suspended,
    topInset: props.topInset,
    warmUp: props.warmUp,
  });
  props.onPrefetch(prefetch);
  return (
    <div>
      {prefetch.showRow ? <span data-status={prefetch.status}>{prefetch.status}</span> : null}
    </div>
  );
}

function render(initial: {
  threadKey?: string;
  store: Store | null;
  ready?: boolean;
  suspended?: boolean;
  topInset?: number;
  warmUp?: boolean;
  connected?: boolean;
}) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement("div");
  const root = createRoot(container);
  const { list, ref } = fakeList();
  let latest: ReturnType<typeof useThreadHistoryPrefetch> | null = null;
  let props = {
    threadKey: "t1",
    ready: true,
    suspended: false,
    topInset: 0,
    warmUp: false,
    connected: true,
    ...initial,
  };
  const draw = () =>
    root.render(
      <Host
        {...props}
        listRef={ref}
        onPrefetch={(prefetch) => {
          latest = prefetch;
        }}
      />,
    );
  act(draw);
  return {
    list,
    status: () => container.querySelector("[data-status]")?.getAttribute("data-status") ?? null,
    prefetch: () => latest!,
    update(next: Partial<typeof props>) {
      props = { ...props, ...next };
      act(draw);
    },
    scrollTo(scroll: number) {
      list.scroll = scroll;
      act(() => latest!.evaluate());
    },
    [Symbol.dispose]() {
      act(() => root.unmount());
    },
  };
}

const HAS_MORE: HistoryState = {
  hasMoreHistory: true,
  historyCursor: "c0",
  loading: false,
  error: null,
};

describe("useThreadHistoryPrefetch", () => {
  it("fills a feed too short to scroll page by page, then offers the button", async () => {
    const store = historyStore(HAS_MORE);
    using view = render({ store });

    expect(store.onLoadEarlier).toHaveBeenCalledTimes(1);
    expect(view.status()).toBe("loading");
    await store.finish({ historyCursor: "c1" });
    expect(store.onLoadEarlier).toHaveBeenCalledTimes(2);
    await store.finish({ historyCursor: "c2" });
    expect(store.onLoadEarlier).toHaveBeenCalledTimes(3);
    await store.finish({ historyCursor: "c3" });

    expect(store.onLoadEarlier).toHaveBeenCalledTimes(3);
    expect(view.status()).toBe("paused");

    view.update({ store: null });
    expect(view.status()).toBe("idle");
    expect(store.onLoadEarlier).toHaveBeenCalledTimes(3);
  });

  it("clears an obsolete retry after a jump finishes history", async () => {
    const store = historyStore(HAS_MORE);
    using view = render({ store });
    await store.finish({ historyCursor: "c1" });
    await store.finish({}, "failed");
    expect(view.status()).toBe("failed");

    view.update({ suspended: true, store: null });
    expect(view.status()).toBe("idle");
    expect(store.onLoadEarlier).toHaveBeenCalledTimes(2);
  });

  it("resumes after a reconnect supplies a new cursor for a failed page", async () => {
    const store = historyStore(HAS_MORE);
    using view = render({ store });
    await store.finish({}, "failed");
    expect(view.status()).toBe("failed");
    act(() => store.set({ historyCursor: "reconnected" }));
    expect(view.status()).toBe("loading");
    expect(store.onLoadEarlier).toHaveBeenCalledTimes(2);
  });

  it("waits out a lost connection, then loads the page without a press", () => {
    const store = historyStore(HAS_MORE);
    using view = render({ store, ready: false, connected: false });
    view.update({ ready: true });
    view.scrollTo(0);
    expect(store.onLoadEarlier).not.toHaveBeenCalled();
    expect(view.status()).toBe("offline");
    view.update({ connected: true });
    expect(store.onLoadEarlier).toHaveBeenCalledTimes(1);
  });

  it.each(["before", "after"] as const)(
    "tries a page the outage cut off once more when it fails %s the reconnect",
    async (order) => {
      const store = historyStore(HAS_MORE);
      using view = render({ store });
      const fail = () => store.finish({ error: "socket closed" }, "failed");
      view.update({ connected: false });
      if (order === "before") await fail();
      view.update({ connected: true });
      if (order === "after") await fail();
      expect(store.onLoadEarlier).toHaveBeenCalledTimes(2);
      expect(view.status()).toBe("loading");
      // The same page failing on a working connection waits for the reader.
      await fail();
      view.scrollTo(0);
      expect(store.onLoadEarlier).toHaveBeenCalledTimes(2);
      expect(view.status()).toBe("failed");
    },
  );

  it("loads the next page as the reader scrolls toward the top, never twice at once", async () => {
    const store = historyStore(HAS_MORE);
    using view = render({ store, ready: false });
    view.list.scroll = 5_000;
    view.update({ ready: true });
    expect(store.onLoadEarlier).not.toHaveBeenCalled();

    for (let scroll = 5_000; scroll >= 0; scroll -= 100) view.scrollTo(scroll);
    expect(store.onLoadEarlier).toHaveBeenCalledTimes(1);

    act(() => view.prefetch().noteUserScroll());
    view.list.scroll = 4_000;
    await store.finish({ historyCursor: "c1" });
    expect(view.status()).toBe("idle");
    for (let scroll = 4_000; scroll >= 0; scroll -= 100) view.scrollTo(scroll);
    expect(store.onLoadEarlier).toHaveBeenCalledTimes(2);
  });

  it("measures distance from the top past a native top inset", () => {
    const store = historyStore(HAS_MORE);
    using view = render({ store, topInset: 100, ready: false });
    // 1150 + 100 inset is past the 1.5-screen threshold of 1200.
    view.list.scroll = 1_150;
    view.update({ ready: true });
    expect(store.onLoadEarlier).not.toHaveBeenCalled();
    view.scrollTo(1_050);
    expect(store.onLoadEarlier).toHaveBeenCalledTimes(1);
  });

  it("waits until the list is ready and while a jump owns history loading", () => {
    const store = historyStore(HAS_MORE);
    using view = render({ store, ready: false, suspended: true });
    expect(store.onLoadEarlier).not.toHaveBeenCalled();
    view.update({ ready: true });
    expect(store.onLoadEarlier).not.toHaveBeenCalled();
    view.update({ suspended: false });
    expect(store.onLoadEarlier).toHaveBeenCalledTimes(1);
  });

  it("shows a failed page with retry that turns to progress at once", async () => {
    const store = historyStore(HAS_MORE);
    using view = render({ store });
    await store.finish({ error: "raw transport error" }, "failed");
    expect(view.status()).toBe("failed");
    expect(store.onLoadEarlier).toHaveBeenCalledTimes(1);

    view.scrollTo(0);
    expect(store.onLoadEarlier).toHaveBeenCalledTimes(1);

    act(() => view.prefetch().loadNow());
    expect(view.status()).toBe("loading");
    expect(store.onLoadEarlier).toHaveBeenCalledTimes(2);
  });

  it("shows a command failure that left no history error, and retries it", async () => {
    const store = historyStore(HAS_MORE);
    using view = render({ store });
    await store.finish({}, "failed");
    expect(view.status()).toBe("failed");
    view.scrollTo(0);
    expect(store.onLoadEarlier).toHaveBeenCalledTimes(1);
  });

  it("asks once when the runtime skips the load", async () => {
    const store = historyStore(HAS_MORE);
    using view = render({ store });
    await store.finish({}, "skipped");
    for (let scroll = 0; scroll < 10; scroll += 1) view.scrollTo(scroll);
    expect(store.onLoadEarlier).toHaveBeenCalledTimes(1);
    expect(view.status()).toBe("paused");
  });

  it("keeps the status row in place after the last page loads", async () => {
    const store = historyStore(HAS_MORE);
    using view = render({ store });
    await store.finish({ hasMoreHistory: false, historyCursor: null });
    expect(view.status()).toBe("idle");
  });

  it("drops a stale request when the feed moves through a thread without history", async () => {
    const first = historyStore(HAS_MORE);
    using view = render({ store: first });
    expect(first.onLoadEarlier).toHaveBeenCalledTimes(1);

    view.update({ threadKey: "t2", store: null });
    expect(view.status()).toBeNull();
    const second = historyStore(HAS_MORE);
    view.update({ threadKey: "t1", store: second });
    expect(second.onLoadEarlier).toHaveBeenCalledTimes(1);
    await first.finish({ historyCursor: "c1" }, "failed");
    expect(view.status()).toBe("loading");
  });

  describe("useThreadHistoryPrefetch warm-up", () => {
    it("loads one older page when a settled first window is sparse, far from the top", async () => {
      const store = historyStore(HAS_MORE);
      using view = render({ store, ready: false, warmUp: true });
      view.list.scroll = 5_000;
      expect(store.onLoadEarlier).not.toHaveBeenCalled();

      view.update({ ready: true });
      expect(store.onLoadEarlier).toHaveBeenCalledTimes(1);
      await store.finish({ historyCursor: "c1" });
      view.scrollTo(4_900);
      expect(store.onLoadEarlier).toHaveBeenCalledTimes(1);
    });

    it("does not warm a window with enough messages, a hidden feed or a jump in flight", () => {
      const store = historyStore(HAS_MORE);
      using view = render({ store, warmUp: false, ready: false });
      view.list.scroll = 5_000;
      view.update({ ready: true });
      view.update({ suspended: true, warmUp: true });
      expect(store.onLoadEarlier).not.toHaveBeenCalled();
      view.update({ suspended: false });
      expect(store.onLoadEarlier).toHaveBeenCalledTimes(1);
    });

    it("warms once per thread", async () => {
      const first = historyStore(HAS_MORE);
      using view = render({ store: first, ready: false, warmUp: true });
      view.list.scroll = 5_000;
      view.update({ ready: true });
      await first.finish({ historyCursor: "c1" });
      expect(first.onLoadEarlier).toHaveBeenCalledTimes(1);

      const second = historyStore(HAS_MORE);
      view.update({ threadKey: "t2", store: second });
      expect(second.onLoadEarlier).toHaveBeenCalledTimes(1);
    });
  });
});
