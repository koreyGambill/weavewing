import { describe, expect, it, vi } from "vite-plus/test";

import {
  THREAD_HISTORY_LOADS_WITHOUT_SCROLL,
  ThreadHistoryPrefetchController,
  type ThreadHistoryLoadOutcome,
  type ThreadHistoryPrefetchSnapshot,
} from "./threadHistoryPrefetch";

const VIEWPORT = 800;

function snapshot(
  overrides: Partial<ThreadHistoryPrefetchSnapshot> = {},
): ThreadHistoryPrefetchSnapshot {
  return {
    hasMoreHistory: true,
    loading: false,
    failed: false,
    suspended: false,
    distanceFromStart: 0,
    viewportLength: VIEWPORT,
    rowCount: 10,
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

describe("ThreadHistoryPrefetchController", () => {
  it("loads pages ahead of an upward scroll, one request at a time", async () => {
    const controller = new ThreadHistoryPrefetchController(() => {});
    const { load, settle } = deferredLoads();
    let rows = 10;
    let offset = 6_000;

    // Each page adds rows above; anchoring moves the offset down by the page's height.
    for (let page = 0; page < 4; page += 1) {
      controller.noteUserScroll("t1");
      while (offset > VIEWPORT * 1.5) {
        offset -= 100;
        controller.evaluate("t1", snapshot({ distanceFromStart: offset, rowCount: rows }), load);
      }
      expect(load).toHaveBeenCalledTimes(page + 1);
      for (let tick = 0; tick < 20; tick += 1) {
        offset = Math.max(0, offset - 50);
        controller.evaluate("t1", snapshot({ distanceFromStart: offset, rowCount: rows }), load);
      }
      expect(load).toHaveBeenCalledTimes(page + 1);
      await settle("loaded");
      rows += 8;
      offset += 3_000;
    }
    expect(load).toHaveBeenCalledTimes(4);
  });

  it("does not load while the reader is far from the top", () => {
    const controller = new ThreadHistoryPrefetchController(() => {});
    const load = vi.fn(async () => "loaded" as const);
    expect(controller.evaluate("t1", snapshot({ distanceFromStart: VIEWPORT * 2 }), load)).toBe(
      false,
    );
    expect(load).not.toHaveBeenCalled();
  });

  it("fills a very short tail with a bounded number of pages, then offers the button", async () => {
    const controller = new ThreadHistoryPrefetchController(() => {});
    const { load, settle } = deferredLoads();
    let rows = 2;
    for (let attempt = 0; attempt < 10; attempt += 1) {
      controller.evaluate("t1", snapshot({ rowCount: rows }), load);
      await settle("loaded");
      rows += 2;
    }
    expect(load).toHaveBeenCalledTimes(THREAD_HISTORY_LOADS_WITHOUT_SCROLL);
    expect(controller.status("t1", snapshot())).toBe("paused");

    controller.noteUserScroll("t1");
    expect(controller.evaluate("t1", snapshot({ rowCount: rows }), load)).toBe(true);
  });

  it("stops when pages add no rows, so a stuck cursor cannot loop", async () => {
    const controller = new ThreadHistoryPrefetchController(() => {});
    const { load, settle } = deferredLoads();
    for (let attempt = 0; attempt < 10; attempt += 1) {
      controller.noteUserScroll("t1");
      controller.evaluate("t1", snapshot({ rowCount: 5 }), load);
      await settle("loaded");
    }
    expect(load).toHaveBeenCalledTimes(2);
    expect(controller.status("t1", snapshot())).toBe("paused");
  });

  it("never auto-retries a failed page and resumes after an explicit retry", async () => {
    const controller = new ThreadHistoryPrefetchController(() => {});
    const { load, settle } = deferredLoads();
    controller.evaluate("t1", snapshot(), load);
    await settle("failed");
    expect(controller.status("t1", snapshot())).toBe("failed");

    for (let tick = 0; tick < 500; tick += 1) {
      controller.noteUserScroll("t1");
      controller.evaluate("t1", snapshot({ distanceFromStart: tick % 10 }), load);
    }
    expect(load).toHaveBeenCalledTimes(1);

    expect(controller.loadNow("t1", snapshot(), load)).toBe(true);
    expect(controller.status("t1", snapshot())).toBe("loading");
    await settle("loaded");
    expect(controller.status("t1", snapshot())).toBe("idle");
    expect(controller.evaluate("t1", snapshot({ rowCount: 20 }), load)).toBe(true);
  });

  it("waits while history state reports a failure, loading or a jump", () => {
    const controller = new ThreadHistoryPrefetchController(() => {});
    const load = vi.fn(async () => "loaded" as const);
    controller.evaluate("t1", snapshot({ failed: true }), load);
    controller.evaluate("t1", snapshot({ loading: true }), load);
    controller.evaluate("t1", snapshot({ suspended: true }), load);
    controller.evaluate("t1", snapshot({ hasMoreHistory: false }), load);
    expect(load).not.toHaveBeenCalled();
    expect(controller.status("t1", snapshot({ failed: true }))).toBe("failed");
  });

  it("ignores a stale request that settles after a thread switch", async () => {
    const onChange = vi.fn();
    const controller = new ThreadHistoryPrefetchController(onChange);
    const { load, settle } = deferredLoads();
    controller.evaluate("t1", snapshot(), load);

    expect(controller.status("t2", snapshot())).toBe("idle");
    expect(controller.evaluate("t2", snapshot(), load)).toBe(true);
    await settle("failed");
    expect(controller.status("t2", snapshot())).toBe("loading");
    await settle("loaded");
    expect(controller.status("t2", snapshot())).toBe("idle");
  });

  it("treats a rejected load as a failure that waits for retry", async () => {
    const controller = new ThreadHistoryPrefetchController(() => {});
    const load = vi.fn(() => Promise.reject(new Error("offline")));
    controller.evaluate("t1", snapshot(), load);
    await Promise.resolve();
    await Promise.resolve();
    expect(controller.status("t1", snapshot())).toBe("failed");
    expect(controller.evaluate("t1", snapshot(), load)).toBe(false);
  });

  it("starts one request across a hundred thousand scroll frames during a load", () => {
    const controller = new ThreadHistoryPrefetchController(() => {});
    const load = vi.fn(() => new Promise<ThreadHistoryLoadOutcome>(() => {}));
    for (let frame = 0; frame < 100_000; frame += 1) {
      controller.evaluate("t1", snapshot({ distanceFromStart: frame % 3_000 }), load);
    }
    expect(load).toHaveBeenCalledTimes(1);
  });
});
