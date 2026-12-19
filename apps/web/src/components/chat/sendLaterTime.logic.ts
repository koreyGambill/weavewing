import { ScheduledTaskRunAt } from "@weave/contracts";
import * as Schema from "effect/Schema";

import { snoozePresetAt } from "../questions/questionSnooze.logic";

const MINUTE_MS = 60_000;
const DURATION_PART = /(\d+)\s*(minutes?|mins?|m|hours?|hrs?|h|days?|d)\s*/gy;
const MINUTES_BY_UNIT = { m: 1, h: 60, d: 24 * 60 };

function durationMinutes(time: string): number {
  if (/^\d+$/.test(time)) return Number(time);
  let minutes = 0;
  let end = 0;
  for (const part of time.matchAll(DURATION_PART)) {
    const unit = part[2]?.[0] as keyof typeof MINUTES_BY_UNIT;
    minutes += Number(part[1]) * MINUTES_BY_UNIT[unit];
    end = part.index + part[0].length;
  }
  return end === time.length ? minutes : 0;
}

/** Validates a timestamp against the server's accepted timestamp range. */
export const isSendLaterTime = Schema.is(ScheduledTaskRunAt);

function futureTimestamp(at: Date, now: Date): string | null {
  if (!(at > now)) return null;
  const iso = at.toISOString();
  return isSendLaterTime(iso) ? iso : null;
}

/** Resolves a delay or local clock time to a future ISO timestamp, using the supplied clock. */
export function parseSendLaterTime(input: string, now: Date): string | null {
  const time = input.trim().toLowerCase();
  if (time === "tomorrow") {
    const at = snoozePresetAt("tomorrow", now);
    return isSendLaterTime(at) ? at : null;
  }

  const clock = /^(tomorrow\s+)?(\d{1,2})(?:\s*:\s*(\d{2}))?\s*(am|pm)?$/.exec(time);
  if (clock && (clock[3] !== undefined || clock[4] !== undefined)) {
    const [, tomorrow, hours, minutes, meridiem] = clock;
    const hour = Number(hours);
    const minute = Number(minutes ?? 0);
    if (minute > 59 || (meridiem ? hour < 1 || hour > 12 : hour > 23)) return null;

    const at = new Date(now);
    if (tomorrow) at.setDate(at.getDate() + 1);
    const localHour = meridiem ? (hour % 12) + (meridiem === "pm" ? 12 : 0) : hour;
    at.setHours(localHour, minute, 0, 0);
    if (!tomorrow && at <= now) {
      const nextDay = new Date(at);
      nextDay.setDate(nextDay.getDate() + 1);
      nextDay.setHours(localHour, minute, 0, 0);
      // Date picks the first occurrence of an ambiguous local time.
      const offsetChange = nextDay.getTimezoneOffset() - at.getTimezoneOffset();
      const repeated = new Date(at.getTime() + offsetChange * MINUTE_MS);
      if (
        repeated > now &&
        repeated.getDate() === at.getDate() &&
        repeated.getHours() === localHour &&
        repeated.getMinutes() === minute
      ) {
        return futureTimestamp(repeated, now);
      }
      at.setTime(nextDay.getTime());
    }
    return at.getHours() === localHour && at.getMinutes() === minute
      ? futureTimestamp(at, now)
      : null;
  }

  const minutes = durationMinutes(time.replace(/^in\s+/, ""));
  const at = new Date(now.getTime() + minutes * MINUTE_MS);
  return futureTimestamp(at, now);
}
