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

/** Resolves a delay or local clock time to a future ISO timestamp, using the supplied clock. */
export function parseSendLaterTime(input: string, now: Date): string | null {
  const time = input.trim().toLowerCase();
  if (time === "tomorrow") return snoozePresetAt("tomorrow", now);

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
      at.setDate(at.getDate() + 1);
      at.setHours(localHour, minute, 0, 0);
    }
    return at.getHours() === localHour && at > now ? at.toISOString() : null;
  }

  const minutes = durationMinutes(time.replace(/^in\s+/, ""));
  const at = new Date(now.getTime() + minutes * MINUTE_MS);
  return at > now ? at.toISOString() : null;
}
