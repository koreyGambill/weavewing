import type { ThroughputLandings, ThroughputSummary } from "@t3tools/contracts";

/** How often an open, visible Throughput view refetches. */
export const THROUGHPUT_REFRESH_MS = 60_000;

const percent = (share: number) => `${Math.round(share * 100)}%`;
const loadText = (load: number) => (load >= 10 ? load.toFixed(0) : load.toFixed(1));

/** Cores with one decimal below ten, whole above. */
export function formatCores(cores: number): string {
  return cores >= 10 ? cores.toFixed(0) : cores.toFixed(1);
}

/** A rate per minute with one decimal below ten, whole above. */
export function formatRate(perMinute: number): string {
  return perMinute >= 10 ? perMinute.toFixed(0) : perMinute.toFixed(1);
}

/** A duration as seconds, minutes or hours, rounded for reading at a glance. */
export function formatDurationMs(ms: number): string {
  if (ms < 1_000) return `${Math.round(ms)} ms`;
  const seconds = ms / 1_000;
  if (seconds < 60) return `${seconds < 10 ? seconds.toFixed(1) : Math.round(seconds)} s`;
  const minutes = seconds / 60;
  if (minutes < 60) return `${Math.round(minutes)} min`;
  return `${(minutes / 60).toFixed(1)} h`;
}

/**
 * The one sentence at the top: whether the machine is over its cores, and how much of the busy CPU
 * ran outside the scheduler. It never states a number the summary could not measure.
 */
export function throughputHeadline(summary: ThroughputSummary): string {
  const { machine, scheduler } = summary;
  if (machine.status !== "measured") return `Machine load is not measured: ${machine.detail}`;
  const { load1, cores } = machine.data;
  const state =
    load1 > cores
      ? "This machine is over its cores"
      : load1 > cores * 0.75
        ? "This machine is busy"
        : "This machine has room";
  const load = `load ${loadText(load1)} on ${cores}`;
  const share =
    scheduler.status === "measured" && scheduler.data.outsideShare !== null
      ? `, ${percent(scheduler.data.outsideShare)} of busy CPU outside the scheduler`
      : "";
  return `${state}: ${load}${share}.`;
}

/** What the landings count is, in words, including when it can undercount. */
export function landingsNote(landings: ThroughputLandings): string {
  const updates = landings.byPush + landings.byFetch;
  if (updates === 0) {
    return `No updates of ${landings.branch} seen by this checkout in 14 days.`;
  }
  const counted = `Updates of ${landings.branch} seen by this checkout: ${landings.byPush} at push time, ${landings.byFetch} by fetch.`;
  if (landings.byPush === 0) {
    return `${counted} This checkout pushed none of them, so each was seen when it fetched, and one fetch can hold several landings.`;
  }
  return landings.byFetch > 0
    ? `${counted} A fetch can hold several landings, so the count can be low.`
    : counted;
}

/** The gates section's span, honest when the journal read stopped at its cap. */
export function gatesWindowLabel(gates: {
  readonly windowMs: number;
  readonly truncated: boolean;
}) {
  const hours = gates.windowMs / 3_600_000;
  return gates.truncated
    ? `last ${hours < 1 ? `${Math.round(hours * 60)} min` : `${hours.toFixed(1)} h`} only: the journal read stopped at its record limit`
    : "last 24 h";
}

interface RefresherOptions {
  readonly intervalMs: number;
  readonly isVisible: () => boolean;
  readonly now: () => number;
  readonly refresh: () => void;
  readonly setTimer: (callback: () => void, delayMs: number) => unknown;
  readonly clearTimer: (timer: unknown) => void;
}

/**
 * Refreshes at most once per interval and only while the page is visible: hiding the page stops
 * the timer, and showing it again refreshes once the interval since the last fetch has passed.
 */
export function createVisibleRefresher(options: RefresherOptions) {
  let timer: unknown = null;
  let lastFetchAt = options.now();
  const cancel = () => {
    if (timer !== null) options.clearTimer(timer);
    timer = null;
  };
  const schedule = () => {
    cancel();
    if (!options.isVisible()) return;
    const delay = Math.max(0, options.intervalMs - (options.now() - lastFetchAt));
    timer = options.setTimer(() => {
      timer = null;
      if (!options.isVisible()) return;
      lastFetchAt = options.now();
      options.refresh();
      schedule();
    }, delay);
  };
  return {
    start: schedule,
    visibilityChanged: schedule,
    stop: cancel,
  };
}
