import { describe, expect, it, vi } from "vite-plus/test";

import {
  THREAD_HISTORY_LOADS_WITHOUT_SCROLL,
  ThreadHistoryPrefetchController,
  threadHistoryPrefetchStatus,
  type ThreadHistoryLoadOutcome,
  type ThreadHistoryPrefetchSnapshot,
} from "./threadHistoryPrefetch";

const VIEWPORT = 800;

function snapshot(
  overrides: Partial<ThreadHistoryPrefetchSnapshot> = {},
): ThreadHistoryPrefetchSnapshot {
  return {
    hasMoreHistory: true,
    cursor: "c0",
    loading: false,
    failed: false,
    connected: true,
    suspended: false,
    distanceFromStart: 0,
    viewportLength: VIEWPORT,
    ...overrides,
  };
}

function deferredLoads() {
  const pending: Array<(outcome: ThreadHistoryLoadOutcome) => void> = [];
  const load = vi.fn(
    () =>
      new Promise<ThreadHistoryLoadOutcome>((resolve) => {
        pending.push(resolve);
      }),
  );
  const settle = async (outcome: ThreadHistoryLoadOutcome) => {
    pending.shift()?.(outcome);
    await Promise.resolve();
    await Promise.resolve();
  };
  return { load, settle };
}

function statusOf(
  controller: ThreadHistoryPrefetchController,
  threadKey: string,
  history = { loading: false, failed: false },
) {
  return threadHistoryPrefetchStatus(controller.getState(), threadKey, {
    hasMoreHistory: true,
    connected: true,
    ...history,
  });
}

describe("ThreadHistoryPrefetchController", () => {
  it("loads pages ahead of an upward scroll, one request at a time", async () => {
    const controller = new ThreadHistoryPrefetchController();
    const { load, settle } = deferredLoads();
    let offset = 6_000;
    for (let page = 0; page < 4; page += 1) {
      const cursor = `c${page}`;
      controller.noteUserScroll("t1");
      while (offset > VIEWPORT * 1.5) {
        offset -= 100;
        controller.evaluate("t1", snapshot({ cursor, distanceFromStart: offset }), load);
      }
      for (let tick = 0; tick < 20; tick += 1) {
        offset = Math.max(0, offset - 50);
        controller.evaluate("t1", snapshot({ cursor, distanceFromStart: offset }), load);
      }
      expect(load).toHaveBeenCalledTimes(page + 1);
      await settle("loaded");
      offset += 3_000;
    }
  });

  it("does not load while the reader is far from the top or the cursor is missing", () => {
    const controller = new ThreadHistoryPrefetchController();
    const load = vi.fn(async () => "loaded" as const);
    controller.evaluate("t1", snapshot({ distanceFromStart: VIEWPORT * 2 }), load);
    controller.evaluate("t1", snapshot({ cursor: null }), load);
    expect(load).not.toHaveBeenCalled();
  });

  it("fills a very short tail with a bounded number of pages, then offers the button", async () => {
    const controller = new ThreadHistoryPrefetchController();
    const { load, settle } = deferredLoads();
    for (let page = 0; page < 10; page += 1) {
      controller.evaluate("t1", snapshot({ cursor: `c${page}` }), load);
      await settle("loaded");
    }
    expect(load).toHaveBeenCalledTimes(THREAD_HISTORY_LOADS_WITHOUT_SCROLL);
    expect(statusOf(controller, "t1")).toBe("paused");

    controller.noteUserScroll("t1");
    expect(controller.evaluate("t1", snapshot({ cursor: "c99" }), load)).toBe(true);
  });

  it("pauses when a loaded page leaves the cursor where it was", async () => {
    const controller = new ThreadHistoryPrefetchController();
    const { load, settle } = deferredLoads();
    controller.evaluate("t1", snapshot(), load);
    await settle("loaded");
    for (let tick = 0; tick < 50; tick += 1) {
      controller.noteUserScroll("t1");
      controller.evaluate("t1", snapshot(), load);
    }
    expect(load).toHaveBeenCalledTimes(1);
    expect(statusOf(controller, "t1")).toBe("paused");
  });

  it("pauses on a skipped load instead of asking again", async () => {
    const controller = new ThreadHistoryPrefetchController();
    const load = vi.fn(async (): Promise<ThreadHistoryLoadOutcome> => "skipped");
    for (let tick = 0; tick < 50; tick += 1) {
      controller.evaluate("t1", snapshot(), load);
      await Promise.resolve();
      await Promise.resolve();
    }
    expect(load).toHaveBeenCalledTimes(1);
    expect(statusOf(controller, "t1")).toBe("paused");
    // A cursor from elsewhere, such as a reconnect snapshot, lifts the stall.
    expect(controller.evaluate("t1", snapshot({ cursor: "c1" }), load)).toBe(true);
  });

  it("does not count a busy load and waits for the other load to move the cursor", async () => {
    const controller = new ThreadHistoryPrefetchController();
    const load = vi.fn(async (): Promise<ThreadHistoryLoadOutcome> => "busy");
    for (let tick = 0; tick < 50; tick += 1) {
      controller.evaluate("t1", snapshot(), load);
      await Promise.resolve();
      await Promise.resolve();
    }
    expect(load).toHaveBeenCalledTimes(1);
    expect(controller.evaluate("t1", snapshot({ cursor: "c1" }), load)).toBe(true);
  });

  it("never auto-retries a failed page and resumes after an explicit retry", async () => {
    const controller = new ThreadHistoryPrefetchController();
    const { load, settle } = deferredLoads();
    controller.evaluate("t1", snapshot(), load);
    await settle("failed");
    expect(statusOf(controller, "t1")).toBe("failed");

    for (let tick = 0; tick < 500; tick += 1) {
      controller.noteUserScroll("t1");
      controller.evaluate("t1", snapshot({ distanceFromStart: tick % 10 }), load);
    }
    expect(load).toHaveBeenCalledTimes(1);

    expect(controller.loadNow("t1", snapshot(), load)).toBe(true);
    // The history error clears only when the runtime commits the new load.
    expect(statusOf(controller, "t1", { loading: false, failed: true })).toBe("loading");
    await settle("loaded");
    expect(statusOf(controller, "t1")).toBe("idle");
    expect(controller.evaluate("t1", snapshot({ cursor: "c1" }), load)).toBe(true);
  });

  it("waits while history state reports a failure, loading or a suspension", () => {
    const controller = new ThreadHistoryPrefetchController();
    const load = vi.fn(async () => "loaded" as const);
    controller.evaluate("t1", snapshot({ failed: true }), load);
    controller.evaluate("t1", snapshot({ loading: true }), load);
    controller.evaluate("t1", snapshot({ suspended: true }), load);
    controller.evaluate("t1", snapshot({ hasMoreHistory: false }), load);
    expect(load).not.toHaveBeenCalled();
  });

  it("ignores a stale request that settles after a thread switch", async () => {
    const controller = new ThreadHistoryPrefetchController();
    const { load, settle } = deferredLoads();
    controller.evaluate("t1", snapshot(), load);

    expect(statusOf(controller, "t2")).toBe("idle");
    expect(controller.evaluate("t2", snapshot(), load)).toBe(true);
    await settle("failed");
    expect(statusOf(controller, "t2")).toBe("loading");
    await settle("loaded");
    expect(statusOf(controller, "t2")).toBe("idle");
  });

  it("treats a rejected load as a failure that waits for retry", async () => {
    const controller = new ThreadHistoryPrefetchController();
    const load = vi.fn(() => Promise.reject(new Error("offline")));
    controller.evaluate("t1", snapshot(), load);
    await Promise.resolve();
    await Promise.resolve();
    expect(statusOf(controller, "t1")).toBe("failed");
    expect(controller.evaluate("t1", snapshot(), load)).toBe(false);
  });

  it("starts one request across a hundred thousand scroll frames during a load", () => {
    const controller = new ThreadHistoryPrefetchController();
    const load = vi.fn(() => new Promise<ThreadHistoryLoadOutcome>(() => {}));
    for (let frame = 0; frame < 100_000; frame += 1) {
      controller.evaluate("t1", snapshot({ distanceFromStart: frame % 3_000 }), load);
    }
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("notifies subscribers only when its state changes", () => {
    const controller = new ThreadHistoryPrefetchController();
    const listener = vi.fn();
    controller.subscribe(listener);
    const load = vi.fn(() => new Promise<ThreadHistoryLoadOutcome>(() => {}));
    controller.evaluate("t1", snapshot(), load);
    const calls = listener.mock.calls.length;
    for (let frame = 0; frame < 1_000; frame += 1) {
      controller.evaluate("t1", snapshot({ distanceFromStart: frame }), load);
    }
    expect(listener).toHaveBeenCalledTimes(calls);
  });
});
