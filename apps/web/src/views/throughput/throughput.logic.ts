import type { ThroughputGates, ThroughputLandings, ThroughputSummary } from "@t3tools/contracts";

/** How often an open, visible Throughput view refetches. */
export const THROUGHPUT_REFRESH_MS = 60_000;

const percent = (share: number) => `${Math.round(share * 100)}%`;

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
 * The one sentence at the top. It states only what the data establishes: the one-minute load
 * against the cores, and Sparkwing's own estimate of the CPU outside admitted jobs when it has one.
 */
export function throughputHeadline(summary: ThroughputSummary): string {
  const { machine, cpuShare } = summary;
  if (machine.status !== "measured") return `Machine load is not measured: ${machine.detail}`;
  const { load1, cores } = machine.data;
  const load =
    load1 > cores
      ? `Over its cores: load ${load1.toFixed(1)} on ${cores}`
      : `Load ${load1.toFixed(1)} on ${cores} cores`;
  const share =
    cpuShare.status === "measured"
      ? `; Sparkwing estimates ${percent(cpuShare.data.share)} of CPU outside the scheduler`
      : "";
  return `${load}${share}.`;
}

/** What the landings count is, in words, including when it can undercount. */
export function landingsNote(landings: ThroughputLandings): string {
  const updates = landings.byPush + landings.byFetch + landings.byOther;
  if (updates === 0) {
    return `No updates of ${landings.branch} recorded by this checkout in 14 days.`;
  }
  const other = landings.byOther > 0 ? `, ${landings.byOther} other` : "";
  const counted = `Updates of ${landings.branch} recorded by this checkout: ${landings.byPush} at push time, ${landings.byFetch} by fetch${other}.`;
  if (landings.byPush === 0) {
    return `${counted} This checkout pushed none of them, so each was seen when it fetched, and one fetch can hold several landings.`;
  }
  return landings.byFetch > 0
    ? `${counted} A fetch can hold several landings, so the count can be low.`
    : counted;
}

/** Above this share of jobs reporting a wait, long waits are drawn as a warning. */
const WAITED_ALERT_SHARE = 0.1;

/** Jobs that waited over five minutes, as a count and a share of those that reported a wait. */
export function waitedOverFiveMinutes(gates: ThroughputGates) {
  const share = gates.waitSamples > 0 ? gates.waitedOver5Min / gates.waitSamples : null;
  const jobs = gates.waitSamples === 1 ? "job" : "jobs";
  return {
    value: String(gates.waitedOver5Min),
    note:
      share === null
        ? "no waits reported"
        : `${percent(share)} of ${gates.waitSamples} ${jobs} reporting a wait`,
    alert: share !== null && share > WAITED_ALERT_SHARE,
  };
}

/** Sections cached longer than the longest cache period plus a margin are drawn as stale. */
export const STALE_AFTER_MS = 2 * 60_000;

/** Whether a section was already old when the server answered. */
export function isStale(section: { readonly measuredAt: number }, generatedAt: number): boolean {
  return generatedAt - section.measuredAt > STALE_AFTER_MS;
}

/**
 * Whether the view may hold its summary query: only with the grant, a server, and a visible page.
 * Hiding the page drops the query, which cancels a request in flight.
 */
export function throughputQueryEnabled(input: {
  readonly permitted: boolean;
  readonly visible: boolean;
  readonly environmentId: string | null;
}): boolean {
  return input.permitted && input.visible && input.environmentId !== null;
}

/** The shortest time between two refreshes the user asks for. */
export const MANUAL_REFRESH_MIN_MS = 5_000;

/** Whether a manual refresh may run now, given when the last one ran. */
export function canRefreshManually(lastAt: number | null, now: number): boolean {
  return lastAt === null || now - lastAt >= MANUAL_REFRESH_MIN_MS;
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
