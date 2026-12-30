import { describe, expect, it } from "vite-plus/test";

import { createWheelGesture } from "./wheelGesture";

const wheel = (timeStamp: number, deltaY: number) => ({ timeStamp, deltaX: 0, deltaY });

describe("wheel gesture", () => {
  it("keeps a coasting trackpad one gesture, however long it coasts", () => {
    const gesture = createWheelGesture();
    let delta = -90;
    for (let at = 1_000; at < 3_000; at += 16) {
      gesture.note(wheel(at, Math.min(-1, Math.round(delta))));
      delta *= 0.96;
    }
    expect(gesture.began()).toBe(1_000);
  });

  it("takes steady scrolling for the reader's own, but not the last pixels of coasting", () => {
    const steady = createWheelGesture();
    const faded = createWheelGesture();
    for (let at = 1_000; at <= 1_400; at += 40) {
      steady.note(wheel(at, -30));
      faded.note(wheel(at, -1));
    }
    expect(steady.began()).toBeGreaterThan(1_000);
    expect(faded.began()).toBe(1_000);
  });

  it.each([
    { name: "after a pause", next: wheel(1_300, -20) },
    { name: "the other way", next: wheel(1_032, 8) },
    { name: "clearly stronger", next: wheel(1_032, -60) },
  ])("starts a new gesture $name", ({ next }) => {
    const gesture = createWheelGesture();
    gesture.note(wheel(1_000, -24));
    gesture.note(wheel(1_016, -20));
    gesture.note(next);
    expect(gesture.began()).toBe(next.timeStamp);
  });
});
