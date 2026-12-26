import { recordSpan, type FinishedSpan } from "./clientTracer";

const SLOW_INPUT_MS = 100;
const LONG_FRAME_MS = 200;
const RECENT_INPUT_MS = 2_000;
const WRITE_EVERY_MS = 60_000;
const KEPT_PER_KIND = 10;
// On the page, not in the module, so a hot reload finds the first start.
const STARTED = Symbol.for("weave.slowInputRecording");

type Entry = Pick<PerformanceEntry, "entryType" | "name" | "startTime" | "duration"> & {
  readonly interactionId?: number;
};

/** Holds the longest inputs and frames as the browser reported them, until they are taken. */
export function slowTimings() {
  const inputs = new Map<number, FinishedSpan>();
  const frames = new Map<number, FinishedSpan>();
  let inputTimes: ReadonlyArray<number> = [];
  const keep = (spans: typeof inputs, id: number, span: FinishedSpan) => {
    if (span.duration <= (spans.get(id)?.duration ?? 0)) return;
    spans.set(id, span);
    if (spans.size <= KEPT_PER_KIND) return;
    const [shortest] = [...spans].reduce((a, b) => (b[1].duration < a[1].duration ? b : a));
    spans.delete(shortest);
  };
  return {
    noteInput(time: number) {
      inputTimes = [...inputTimes.slice(-19), time];
    },
    add({ entryType, name, startTime: start, duration, interactionId = 0 }: Entry) {
      if (entryType === "event" && interactionId > 0 && duration >= SLOW_INPUT_MS) {
        const input = /^(pointer|mouse|click|contextmenu)/.test(name) ? "pointer" : "key";
        const attributes = { "weave.input": input };
        keep(inputs, interactionId, { name: "web.input.slow", start, duration, attributes });
      } else if (entryType === "long-animation-frame" && duration >= LONG_FRAME_MS) {
        // Frames are reported late, so newer inputs may already be known.
        const since = start - (inputTimes.findLast((time) => time <= start) ?? -Infinity);
        const attributes: FinishedSpan["attributes"] =
          since <= RECENT_INPUT_MS ? { "weave.since_input_ms": Math.round(since) } : {};
        keep(frames, start, { name: "web.frame.long", start, duration, attributes });
      }
    },
    take() {
      const spans = [...inputs.values(), ...frames.values()];
      inputs.clear();
      frames.clear();
      return spans;
    },
  };
}

/** Records slow inputs and long frames for the life of the page, with nothing about their content. */
export function startSlowInputRecording() {
  if (Reflect.has(globalThis, STARTED)) return;
  Reflect.set(globalThis, STARTED, true);
  const timings = slowTimings();
  const observer = new PerformanceObserver((list) => list.getEntries().forEach(timings.add));
  const write = () => {
    observer.takeRecords().forEach(timings.add);
    timings.take().forEach(recordSpan);
  };
  for (const type of ["event", "long-animation-frame"]) {
    if (!PerformanceObserver.supportedEntryTypes.includes(type)) continue;
    observer.observe({ type, durationThreshold: SLOW_INPUT_MS } as PerformanceObserverInit);
  }
  for (const type of ["pointerdown", "pointerup", "keydown"]) {
    const note = (event: Event) => timings.noteInput(event.timeStamp);
    window.addEventListener(type, note, { capture: true, passive: true });
  }
  window.setInterval(write, WRITE_EVERY_MS);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") write();
  });
}
