const SLOW_INPUT_MS = 100;
const LONG_FRAME_MS = 200;
const KEPT_PER_KIND = 10;
const RECENT_TAP_MS = 2_000;
// The app was suspended in between.
const IMPLAUSIBLE_MS = 60_000;

/** All that is recorded. `start` is a `performance.now()` time, `duration` is in milliseconds. */
interface Timing {
  readonly name: "mobile.input.slow" | "mobile.frame.long" | "mobile.thread.open";
  readonly start: number;
  readonly duration: number;
  readonly loaded?: "full" | "resumed";
}
type Opening = Pick<Timing, "start" | "loaded"> & { readonly key: string; readonly shown?: number };
type Entry = Pick<PerformanceEntry, "entryType" | "name" | "startTime" | "duration">;

export function clientTimings() {
  let timings: Array<Timing> = [];
  let lastTap = -Infinity;
  let opening: Opening | null = null;
  const add = (timing: Timing) => {
    if (timing.duration < IMPLAUSIBLE_MS) timings.push(timing);
  };
  return {
    addEntry({ entryType, name, startTime: start, duration }: Entry) {
      // React Native reports no interaction ids, so the end of a touch stands for the tap.
      if (entryType === "event" && name === "touchend" && duration >= SLOW_INPUT_MS) {
        add({ name: "mobile.input.slow", start, duration });
      } else if (entryType === "longtask" && duration >= LONG_FRAME_MS) {
        add({ name: "mobile.frame.long", start, duration });
      }
    },
    noteTap(time: number) {
      lastTap = time;
    },
    openThread(key: string, time: number) {
      opening = { key, start: time - lastTap <= RECENT_TAP_MS ? lastTap : time };
    },
    /** Ends once its messages are laid out and the server has answered, in either order. */
    updateThread(key: string, update: Pick<Opening, "shown" | "loaded">) {
      if (opening?.key !== key) return;
      opening = { ...update, ...opening };
      const { start, shown, loaded } = opening;
      if (shown === undefined || loaded === undefined) return;
      opening = null;
      add({ name: "mobile.thread.open", start, duration: shown - start, loaded });
    },
    dropThread() {
      opening = null;
    },
    /** Every opened thread, and the longest of the rest. */
    take() {
      const taken = timings.sort((left, right) => right.duration - left.duration);
      timings = [];
      return taken.filter(
        ({ name }, index) =>
          name === "mobile.thread.open" ||
          taken.slice(0, index).filter((longer) => longer.name === name).length < KEPT_PER_KIND,
      );
    },
  };
}

/** The timings as OTLP/JSON. `wallClock` is the date at `performance.now()` 0. */
export function timingsBody(
  timings: ReadonlyArray<Timing>,
  wallClock: number,
  randomHex: (bytes: number) => string,
) {
  const nanos = (time: number) => `${Math.round(wallClock + time)}000000`;
  const text = (key: string, stringValue: string) => ({ key, value: { stringValue } });
  const spans = timings.map(({ name, start, duration, loaded }) => ({
    traceId: randomHex(16),
    spanId: randomHex(8),
    name,
    kind: 1,
    startTimeUnixNano: nanos(start),
    endTimeUnixNano: nanos(start + duration),
    attributes: loaded === undefined ? [] : [text("weave.loaded", loaded)],
  }));
  const resource = { attributes: [text("service.name", "weave-mobile")] };
  return { resourceSpans: [{ resource, scopeSpans: [{ scope: {}, spans }] }] };
}
