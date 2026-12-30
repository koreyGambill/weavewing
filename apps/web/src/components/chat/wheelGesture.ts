/** A longer pause than this between two wheel events ends a gesture. A coasting trackpad sends one per frame. */
const GESTURE_PAUSE_MS = 150;
/** Coasting only gets weaker, with some unevenness, so a clearly stronger event is a new gesture. */
const STRONGER = 2;
const STRONGER_BY_PX = 12;

/** So many events in a row without getting weaker are the reader's own, such as a steady mouse wheel. */
const STEADY_EVENTS = 8;
/** The end of coasting: single pixels, which no longer get weaker. */
const FADED_PX = 4;

type Wheel = Pick<WheelEvent, "timeStamp" | "deltaX" | "deltaY">;

/** Follows wheel events and tells when the gesture that each belongs to began. */
export function createWheelGesture() {
  let last: { readonly at: number; readonly delta: number } | null = null;
  let began = Number.NEGATIVE_INFINITY;
  let steady = 0;
  return {
    note({ timeStamp, deltaX, deltaY }: Wheel) {
      const delta = Math.abs(deltaY) >= Math.abs(deltaX) ? deltaY : deltaX;
      const continues =
        last !== null &&
        timeStamp - last.at <= GESTURE_PAUSE_MS &&
        delta * last.delta >= 0 &&
        Math.abs(delta) <=
          Math.max(Math.abs(last.delta) * STRONGER, Math.abs(last.delta) + STRONGER_BY_PX);
      steady = continues && last && Math.abs(delta) >= Math.abs(last.delta) ? steady + 1 : 0;
      if (!continues || (steady >= STEADY_EVENTS && Math.abs(delta) > FADED_PX)) began = timeStamp;
      last = { at: timeStamp, delta };
    },
    /** When the gesture of the latest wheel event began. */
    began: () => began,
    lastAt: () => last?.at ?? Number.NEGATIVE_INFINITY,
  };
}

/** The page's wheel gesture, over whatever it is: one can begin on the thread before, or the list. */
export const pageWheelGesture = createWheelGesture();

if (typeof window !== "undefined") {
  window.addEventListener("wheel", (event) => pageWheelGesture.note(event), {
    capture: true,
    passive: true,
  });
}
