import { describe, expect, test } from "vite-plus/test";

import { createPageScrollController, getTimelinePageScrollKey } from "./pageScrollController";

describe("page scroll helpers", () => {
  const composerPageScrollEvent = (
    overrides: Partial<Parameters<typeof getTimelinePageScrollKey>[0]> = {},
  ) => ({
    altKey: false,
    clientHeight: 200,
    ctrlKey: false,
    defaultPrevented: false,
    isComposing: false,
    key: "PageDown",
    keyCode: 34,
    metaKey: false,
    scrollHeight: 200,
    scrollTop: 0,
    shiftKey: false,
    ...overrides,
  });

  test("leaves page keys to IME composition", () => {
    expect(getTimelinePageScrollKey(composerPageScrollEvent({ isComposing: true }))).toBeNull();
    expect(getTimelinePageScrollKey(composerPageScrollEvent({ keyCode: 229 }))).toBeNull();
  });

  test("leaves page keys to an overflowing composer until it reaches the boundary", () => {
    expect(
      getTimelinePageScrollKey(composerPageScrollEvent({ scrollHeight: 600, scrollTop: 0 })),
    ).toBeNull();
    expect(
      getTimelinePageScrollKey(
        composerPageScrollEvent({
          key: "PageUp",
          keyCode: 33,
          scrollHeight: 600,
          scrollTop: 400,
        }),
      ),
    ).toBeNull();

    expect(
      getTimelinePageScrollKey(
        composerPageScrollEvent({
          key: "PageUp",
          keyCode: 33,
          scrollHeight: 600,
          scrollTop: 0,
        }),
      ),
    ).toBe("PageUp");
    expect(
      getTimelinePageScrollKey(composerPageScrollEvent({ scrollHeight: 600, scrollTop: 400 })),
    ).toBe("PageDown");
  });

  test("hands off page keys within a fractional pixel of the composer boundary", () => {
    expect(
      getTimelinePageScrollKey(
        composerPageScrollEvent({
          key: "PageUp",
          keyCode: 33,
          scrollHeight: 600,
          scrollTop: 0.5,
        }),
      ),
    ).toBe("PageUp");
    expect(
      getTimelinePageScrollKey(composerPageScrollEvent({ scrollHeight: 600, scrollTop: 399.5 })),
    ).toBe("PageDown");
  });
});

describe("page scroll with slow frames", () => {
  const PRESSED_AT = 1_000;

  function setup() {
    let frame: FrameRequestCallback | null = null;
    let holdTimer: (() => void) | null = null;
    let now = PRESSED_AT;
    const container = {
      clientHeight: 836,
      scrollHeight: 5_000,
      scrollTop: 2_000,
      getBoundingClientRect: () => ({ height: 836 }),
    };
    const controller = createPageScrollController({
      getContainer: () => container,
      getScrollPaddingBottomPx: () => 0,
      env: {
        now: () => now,
        requestAnimationFrame: (callback) => {
          frame = callback;
          return 1;
        },
        cancelAnimationFrame: () => {
          frame = null;
        },
        setTimeout: (callback) => {
          holdTimer = callback;
          return 1;
        },
        clearTimeout: () => {
          holdTimer = null;
        },
        prefersReducedMotion: () => false,
      },
    });
    return {
      container,
      controller,
      paint: (at: number) => {
        const callback = frame;
        frame = null;
        callback?.(at);
      },
      holdDelayPasses: (at: number) => {
        now = at;
        holdTimer?.();
      },
    };
  }

  // A frame carries the time it began, which can be before the key press it paints.
  test("never moves against the key when a frame began before the press", () => {
    const { container, controller, paint, holdDelayPasses } = setup();
    controller.handleKeyDown("PageUp");
    paint(PRESSED_AT - 12);
    expect(container.scrollTop).toBe(2_000);
    paint(PRESSED_AT + 150);
    expect(container.scrollTop).toBe(1_200);
    holdDelayPasses(PRESSED_AT + 160);
    paint(PRESSED_AT + 152);
    expect(container.scrollTop).toBe(1_200);
  });

  test("scrolls a whole page when no frame painted before the hold delay", () => {
    const { container, controller, holdDelayPasses } = setup();
    controller.handleKeyDown("PageUp");
    holdDelayPasses(PRESSED_AT + 150);
    controller.handleKeyUp("PageUp");
    expect(container.scrollTop).toBe(1_200);
  });
});
