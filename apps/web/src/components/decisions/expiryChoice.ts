import type { DecisionExpiry } from "@weave/contracts";

/** A calendar day as the date input writes it, `YYYY-MM-DD`. */
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * The instant a decision or instruction chosen to last through `day` ends: the start of the next
 * day in the reader's time zone. It applies through the whole of `day` and stops at that
 * midnight. Null for a day that is not a real date.
 */
export function endOfLocalDay(day: string): Date | null {
  const match = DAY.exec(day);
  if (match === null) return null;
  const [year, month, date] = [Number(match[1]), Number(match[2]) - 1, Number(match[3])];
  const start = new Date(year, month, date);
  if (start.getFullYear() !== year || start.getMonth() !== month || start.getDate() !== date)
    return null;
  return new Date(year, month, date + 1);
}

/** An expiry lasting through `day`, or null when `day` is invalid or already over at `nowMs`. */
export function expiryThroughDay(day: string, nowMs: number): DecisionExpiry | null {
  const end = endOfLocalDay(day);
  if (end === null || end.getTime() <= nowMs) return null;
  return { kind: "date", at: end.toISOString() };
}

const pad = (value: number) => String(value).padStart(2, "0");

/** The local calendar day of an instant, as the date input reads it. */
export function localDay(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * The last local day an expiry at `at` covers: the day before when it ends exactly at a local
 * midnight, else the day it ends on.
 */
export function lastLocalDay(at: string): string {
  const end = new Date(at);
  const midnight =
    end.getHours() === 0 &&
    end.getMinutes() === 0 &&
    end.getSeconds() === 0 &&
    end.getMilliseconds() === 0;
  return localDay(midnight ? new Date(end.getFullYear(), end.getMonth(), end.getDate() - 1) : end);
}

/** The reader's time zone, such as "America/Denver". */
const localTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

const longDay = new Intl.DateTimeFormat(undefined, { dateStyle: "full" });
const exact = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  timeZoneName: "short",
});

/** What choosing `day` means, inclusive of the whole day and exclusive of the next midnight. */
export function describeThroughDay(day: string): string | null {
  const end = endOfLocalDay(day);
  if (end === null) return null;
  const last = new Date(end.getFullYear(), end.getMonth(), end.getDate() - 1);
  return `Applies through ${longDay.format(last)} and stops at ${exact.format(end)} (${localTimeZone()}).`;
}

/** An exact end time in the reader's zone, with the zone named. */
export const describeExactEnd = (at: string) =>
  `Stops at ${exact.format(new Date(at))} (${localTimeZone()}).`;
