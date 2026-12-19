import type { ScheduledTask } from "@weave/contracts";

/** An automation run the calendar expects on a day, at a time or repeating through it. */
export type AutomationAgendaEntry =
  | { readonly kind: "at"; readonly task: ScheduledTask; readonly at: number }
  | { readonly kind: "repeating"; readonly task: ScheduledTask; readonly everyMs: number };

/** Intervals shorter than this list once per day instead of once per run. */
const REPEATING_BELOW_MS = 60 * 60_000;
const MAX_RUNS_PER_TASK = 48;

/** Milliseconds `zone` is ahead of UTC at `at`. */
function zoneOffset(at: number, zone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  }).formatToParts(at);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((entry) => entry.type === type)?.value ?? 0);
  const asUtc = Date.UTC(
    part("year"),
    part("month") - 1,
    part("day"),
    part("hour"),
    part("minute"),
    part("second"),
  );
  return asUtc - (at - (at % 1000));
}

/** The calendar date `at` falls on in `zone`, as UTC midnight of that date. */
function zoneDate(at: number, zone: string | undefined): number {
  if (zone === undefined) {
    const local = new Date(at);
    return Date.UTC(local.getFullYear(), local.getMonth(), local.getDate());
  }
  const shifted = at + zoneOffset(at, zone);
  return shifted - (((shifted % 86_400_000) + 86_400_000) % 86_400_000);
}

/** The instant a wall-clock time on a zone's date happens. */
function zonedInstant(date: number, minutes: number, zone: string | undefined): number {
  if (zone === undefined) {
    const day = new Date(date);
    return new Date(
      day.getUTCFullYear(),
      day.getUTCMonth(),
      day.getUTCDate(),
      Math.floor(minutes / 60),
      minutes % 60,
    ).getTime();
  }
  const wall = date + minutes * 60_000;
  const first = wall - zoneOffset(wall, zone);
  return wall - zoneOffset(first, zone);
}

function fixedTimeRuns(
  schedule: Extract<ScheduledTask["schedule"], { type: "fixed_time" }>,
  from: number,
  to: number,
  zone: string | undefined,
): ReadonlyArray<number> {
  const [hours = 0, minutes = 0] = schedule.timeOfDay.split(":").map(Number);
  const weekdays = schedule.weekdays ?? [];
  const runs: number[] = [];
  // The local day can span two dates in the server's zone.
  for (let date = zoneDate(from, zone); date <= zoneDate(to - 1, zone); date += 86_400_000) {
    if (weekdays.length > 0 && !weekdays.includes(new Date(date).getUTCDay())) continue;
    const at = zonedInstant(date, hours * 60 + minutes, zone);
    if (at >= from && at < to) runs.push(at);
  }
  return runs;
}

function intervalRuns(nextRunAt: number, everyMs: number, from: number, to: number) {
  const runs: number[] = [];
  let at =
    nextRunAt < from ? nextRunAt + Math.ceil((from - nextRunAt) / everyMs) * everyMs : nextRunAt;
  for (; at < to && runs.length < MAX_RUNS_PER_TASK; at += everyMs) runs.push(at);
  return runs;
}

/**
 * The runs enabled, time-based automations are scheduled for between `dayStart` and `dayEnd`,
 * from `now` on: past runs are in run history. Event, webhook and wake triggers have no time, and
 * agents' wakes are not automations, so none of them show.
 * `timeZone` is the server's zone, which fixed-time schedules follow.
 */
export function automationAgenda(input: {
  readonly tasks: ReadonlyArray<ScheduledTask>;
  readonly dayStart: number;
  readonly dayEnd: number;
  readonly now: number;
  readonly timeZone?: string | undefined;
}): ReadonlyArray<AutomationAgendaEntry> {
  const from = Math.max(input.dayStart, input.now);
  const to = input.dayEnd;
  if (from >= to) return [];
  const timed: Array<Extract<AutomationAgendaEntry, { kind: "at" }>> = [];
  const repeating: Array<Extract<AutomationAgendaEntry, { kind: "repeating" }>> = [];
  for (const task of input.tasks) {
    if (
      !task.enabled ||
      task.wake === true ||
      task.blockedByPolicy !== undefined ||
      task.nextRunAt === null
    )
      continue;
    const next = Date.parse(task.nextRunAt);
    const schedule = task.schedule;
    if (schedule.type === "once" || schedule.type === "cron") {
      if (next >= from && next < to) timed.push({ kind: "at", task, at: next });
    } else if (schedule.type === "fixed_time") {
      for (const at of fixedTimeRuns(schedule, Math.max(from, next), to, input.timeZone))
        timed.push({ kind: "at", task, at });
    } else if (
      schedule.type === "interval" &&
      schedule.wakeWhen === undefined &&
      !schedule.idleCheckin
    ) {
      const runs = intervalRuns(next, schedule.everyMs, from, to);
      if (runs.length === 0) continue;
      if (schedule.everyMs < REPEATING_BELOW_MS)
        repeating.push({ kind: "repeating", task, everyMs: schedule.everyMs });
      else for (const at of runs) timed.push({ kind: "at", task, at });
    }
  }
  timed.sort((a, b) => a.at - b.at || a.task.title.localeCompare(b.task.title));
  repeating.sort((a, b) => a.everyMs - b.everyMs || a.task.title.localeCompare(b.task.title));
  return [...repeating, ...timed];
}
