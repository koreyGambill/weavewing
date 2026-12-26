import type { PhoneTiming } from "@weave/contracts";

const SLOW_INPUT_MS = 100;
const LONG_FRAME_MS = 200;
const LONGEST_MS = 60_000;
const PER_MINUTE = 10;
// A screen that appears later than this was not opened by that navigation.
const NAVIGATION_MS = 5_000;

type Update = { readonly shown?: number; readonly loaded?: "snapshot" | "resumed" };
type Entry = Pick<PerformanceEntry, "entryType" | "name" | "startTime" | "duration">;
interface Watch {
  readonly key: string;
  readonly since: number;
  readonly send: (timing: PhoneTiming) => void;
  opening: (Update & { readonly start: number }) | null;
}

/** Times are `performance.now()`. Nothing is kept: a timing is sent when it arises, or never. */
export function phoneTimings(now: () => number) {
  let navigatedAt = -Infinity;
  let watch: Watch | null = null;
  const sent = new Map<string, ReadonlyArray<number>>();
  const send = (
    name: PhoneTiming["name"],
    start: number,
    end: number,
    loaded?: Update["loaded"],
  ) => {
    const time = now();
    const recent = (sent.get(name) ?? []).filter((at) => time - at < 60_000);
    if (!watch || time - start > LONGEST_MS || recent.length >= PER_MINUTE) return;
    sent.set(name, [...recent, time]);
    const when = {
      startedAgoMs: Math.round(time - start),
      durationMs: Math.max(0, Math.round(end - start)),
    };
    if (name !== "mobile.thread.open") watch.send({ name, ...when });
    else if (loaded) watch.send({ name, ...when, loaded });
  };
  return {
    navigated() {
      navigatedAt = now();
    },
    /** Measures while this thread is what the user sees, for the server `send` reaches. */
    watch(key: string, send: Watch["send"]) {
      const since = now();
      const opening = since - navigatedAt <= NAVIGATION_MS ? { start: navigatedAt } : null;
      navigatedAt = -Infinity;
      const mine: Watch = { key, since, send, opening };
      watch = mine;
      return () => {
        // The next thread can appear before this one is left.
        if (watch === mine) watch = null;
      };
    },
    /** An opening ends once its messages are laid out and the server has answered. */
    update(key: string, update: Update) {
      if (watch?.key !== key || !watch.opening) return;
      watch.opening = { ...update, ...watch.opening };
      const { start, shown, loaded } = watch.opening;
      if (shown === undefined || loaded === undefined) return;
      watch.opening = null;
      send("mobile.thread.open", start, shown, loaded);
    },
    /** Entries are reported late. One from before this watch belongs to something else. */
    addEntry({ entryType, name, startTime, duration }: Entry) {
      if (!watch || startTime < watch.since) return;
      // React Native reports no interaction ids, so the end of a touch stands for the tap.
      if (entryType === "event" && name === "touchend" && duration >= SLOW_INPUT_MS) {
        send("mobile.input.slow", startTime, startTime + duration);
      } else if (entryType === "longtask" && duration >= LONG_FRAME_MS) {
        send("mobile.frame.long", startTime, startTime + duration);
      }
    },
  };
}
