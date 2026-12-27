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
  it("ends only once a correction the list held back has landed and been checked", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) =>
      setTimeout(() => callback(0), 16),
    );
    let resized: () => void = () => {};
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: (entries: ReadonlyArray<unknown>) => void) {
          resized = () => callback([{ target: content, contentRect: { width: 1, height: 1 } }]);
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    const content = {};
    const element = {
      scrollTop: 0,
      scrollHeight: 10_000,
      clientHeight: 800,
      firstElementChild: content,
      getBoundingClientRect: () => ({ top: 0 }),
    };
    // The list guessed the row at 3000, and its first measurement says 5000.
    let rowTop = 3_000;
    let held: (() => void) | undefined;
    let holding = true;
    const list = {
      getScrollableNode: () => element,
      getState: () => ({
        data: [{ id: "row" }],
        indexByKey: () => 0,
        elementAtIndex: () => ({
          getBoundingClientRect: () => ({ top: rowTop - element.scrollTop }),
        }),
      }),
      scrollToIndex: async () => {
        element.scrollTop = 3_000;
      },
      scrollToOffset: ({ offset }: { offset: number }) =>
        new Promise<void>((resolve) => {
          const land = () => {
            element.scrollTop = offset;
            resolve();
          };
          if (holding) held = land;
          else land();
        }),
    };
    const viewport = {
      scrollNode: element,
      navigate: () => {},
      holdProgrammaticScroll: () => () => {},
      subscribe: () => () => {},
    };
    const onPositioned = vi.fn();
    startTimelinePositionRestore({
      list: list as unknown as LegendListRef,
      viewport: viewport as unknown as TimelineViewport,
      listIdentityKey: "thread",
      listOpenedOn: null,
      rememberedPosition: { rowId: "row", offsetWithinRow: 0, scrollOffset: 0, atEnd: false },
      citationPending: false,
      releaseForFind: false,
      onPositioned,
    });
    rowTop = 5_000;
    resized();
    // More measurements put the row back where it stands, while the list still holds the request.
    rowTop = 3_000;
    await vi.advanceTimersByTimeAsync(200);
    expect(held).toBeDefined();
    expect(onPositioned).not.toHaveBeenCalled();

    holding = false;
    held!();
    expect(element.scrollTop).toBe(5_000);
    await vi.advanceTimersByTimeAsync(200);
    vi.useRealTimers();
    vi.unstubAllGlobals();

    expect(element.scrollTop).toBe(3_000);
    expect(onPositioned).toHaveBeenCalledWith("thread");
  });
});
