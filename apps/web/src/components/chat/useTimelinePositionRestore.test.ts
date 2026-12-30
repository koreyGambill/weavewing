import { describe, expect, it, vi } from "vite-plus/test";
import type { LegendListRef } from "@legendapp/list/react";
import type { TimelineViewport } from "./timelineViewport";
import {
  measuredEndOffset,
  settleListScroll,
  startTimelinePositionRestore,
} from "./useTimelinePositionRestore";

describe("settleListScroll", () => {
  it("hands off when a streaming reply keeps moving the end", async () => {
    vi.useFakeTimers();
    // The node test environment has no animation frames; fake ones run on the fake clock.
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) =>
      setTimeout(() => callback(0), 16),
    );
    // Every correction lands, then the reply grows before the next frame.
    const element = { scrollTop: 0, scrollHeight: 5_000, clientHeight: 800 };
    const list = {
      getScrollableNode: () => element as unknown as HTMLElement,
      scrollToOffset: async ({ offset }: { offset: number }) => {
        element.scrollTop = offset;
        element.scrollHeight += 40;
      },
    };

    let settled = false;
    void settleListScroll(list, measuredEndOffset, () => false).then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(5_000);
    vi.useRealTimers();
    vi.unstubAllGlobals();

    expect(settled).toBe(true);
  });
});

describe("startTimelinePositionRestore", () => {
  /** A list that guessed the remembered row at 3000 and holds requests back, the first if asked. */
  function restoreInHoldingList({ holdsFirstJump = false, savedRowId = "row" } = {}) {
    vi.useFakeTimers();
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) =>
      setTimeout(() => callback(0), 16),
    );
    const content = {};
    let height = 0;
    let deliver: (entries: ReadonlyArray<unknown>) => void = () => {};
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: (entries: ReadonlyArray<unknown>) => void) {
          deliver = callback;
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    const element = {
      scrollTop: 0,
      scrollHeight: 10_000,
      clientHeight: 800,
      firstElementChild: content,
      getBoundingClientRect: () => ({ top: 0 }),
    };
    const fake = { rowTop: 3_000, holding: true, requests: [] as number[] };
    let held: { readonly land: () => void; readonly drop: () => void } | undefined;
    const release = () => {
      const request = held;
      held = undefined;
      request?.land();
    };
    const request = (offset: number, holds: boolean) =>
      new Promise<void>((resolve) => {
        held?.drop();
        held = {
          land: () => {
            element.scrollTop = offset;
            resolve();
          },
          drop: resolve,
        };
        if (!holds) release();
      });
    const list = {
      getScrollableNode: () => element,
      getState: () => ({
        data: [{ id: "row" }],
        indexByKey: () => 0,
        elementAtIndex: () => ({
          getBoundingClientRect: () => ({ top: fake.rowTop - element.scrollTop }),
        }),
      }),
      scrollToIndex: () => request(3_000, holdsFirstJump),
      scrollToEnd: () => request(9_200, false),
      scrollToOffset: ({ offset }: { offset: number }) => {
        fake.requests.push(offset);
        return request(offset, fake.holding);
      },
      cancelScroll: () => {
        held?.drop();
        held = undefined;
      },
    };
    let navigate = () => {};
    const releaseFollow = vi.fn();
    const viewport = {
      scrollNode: element,
      navigate: releaseFollow,
      holdProgrammaticScroll: () => () => {},
      subscribe: (listener: () => void) => {
        navigate = listener;
        return () => {};
      },
    };
    const onPositioned = vi.fn();
    const onAbandoned = vi.fn();
    const cleanUp = startTimelinePositionRestore({
      list: list as unknown as LegendListRef,
      viewport: viewport as unknown as TimelineViewport,
      listIdentityKey: "thread",
      listOpenedOn: null,
      rememberedPosition: { rowId: savedRowId, offsetWithinRow: 0, scrollOffset: 0, atEnd: false },
      citationPending: false,
      releaseForFind: false,
      onPositioned,
      onAbandoned,
    });
    return {
      element,
      fake,
      onPositioned,
      onAbandoned,
      releaseFollow,
      release,
      cleanUp,
      navigate: () => navigate(),
      measure: (rowTop: number) => {
        fake.rowTop = rowTop;
        height += 1;
        deliver([{ target: content, contentRect: { width: 1, height } }]);
      },
      [Symbol.dispose]: () => {
        cleanUp();
        vi.useRealTimers();
        vi.unstubAllGlobals();
      },
    };
  }

  it("goes to the end, and keeps following it, when the saved row is gone", async () => {
    using restore = restoreInHoldingList({ savedRowId: "a-step-of-a-folded-turn" });
    await vi.advanceTimersByTimeAsync(200);
    expect(restore.element.scrollTop).toBe(9_200);
    expect(restore.fake.requests).toEqual([]);
    expect(restore.releaseFollow).not.toHaveBeenCalled();
    expect(restore.onPositioned).toHaveBeenCalledWith("thread");
  });

  it("ends only once a correction the list held back has landed and been checked", async () => {
    using restore = restoreInHoldingList();
    restore.measure(5_000);
    // The row is back where it stands, while the list still holds the request.
    restore.measure(3_000);
    await vi.advanceTimersByTimeAsync(200);
    expect(restore.fake.requests).toEqual([5_000]);
    expect(restore.onPositioned).not.toHaveBeenCalled();

    restore.fake.holding = false;
    restore.release();
    expect(restore.element.scrollTop).toBe(5_000);
    await vi.advanceTimersByTimeAsync(200);
    expect(restore.element.scrollTop).toBe(3_000);
    expect(restore.onPositioned).toHaveBeenCalledWith("thread");
  });

  it("asks a list that holds a correction back only once for the same place", () => {
    using restore = restoreInHoldingList();
    for (let measurement = 0; measurement < 12; measurement++) restore.measure(5_000);
    expect(restore.fake.requests).toEqual([5_000]);
    restore.measure(6_000);
    expect(restore.fake.requests).toEqual([5_000, 6_000]);
  });

  it("says that it was abandoned, not that it found the place, when the reader moves", async () => {
    using restore = restoreInHoldingList();
    restore.navigate();
    await vi.advanceTimersByTimeAsync(200);
    expect(restore.onAbandoned.mock.calls).toEqual([["thread"]]);
    expect(restore.onPositioned).not.toHaveBeenCalled();
  });

  it.each([
    { what: "its first jump", when: "the reader moves" },
    { what: "its first jump", when: "another thread shows" },
    { what: "a correction", when: "the reader moves" },
    { what: "a correction", when: "another thread shows" },
  ])("drops $what the list held back once $when", async ({ what, when }) => {
    using restore = restoreInHoldingList({ holdsFirstJump: what === "its first jump" });
    if (what === "a correction") restore.measure(5_000);
    if (when === "the reader moves") restore.navigate();
    else restore.cleanUp();
    restore.element.scrollTop = 1_200;
    restore.release();
    await vi.advanceTimersByTimeAsync(200);
    expect(restore.element.scrollTop).toBe(1_200);
  });
});
