import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import ICAL from "ical.js";
import { findMeetingUrl } from "@weave/shared/meetingUrl";

/**
 * Parsing and range expansion for iCalendar (RFC 5545) feeds. ical.js reads the text (line
 * folding, escaping, VTIMEZONE, RRULE, EXDATE, RDATE); this module decides the instants. A TZID
 * that names an IANA zone is read with the platform's time zone data, which is more current than
 * the rules a feed embeds, so only zones Intl does not know fall back to the feed's VTIMEZONE.
 */

type IcalTime = ICAL.Time;
type IcalComponent = ICAL.Component;

/** How one property's wall-clock time maps to an instant. */
type Zone =
  | { readonly kind: "utc" }
  | { readonly kind: "iana"; readonly timeZone: string }
  // The feed's own VTIMEZONE, for names Intl does not know.
  | { readonly kind: "embedded" }
  // No zone, or one nobody defines: the reader's zone.
  | { readonly kind: "floating" };

export type IcsEventStatus = "confirmed" | "tentative" | "cancelled";

interface ParsedEvent {
  readonly uid: string;
  readonly title: string;
  readonly location: string | undefined;
  readonly description: string | undefined;
  readonly url: string | undefined;
  /** Undefined where the feed doesn't say. */
  readonly private: boolean | undefined;
  readonly meetingUrl: string | undefined;
  readonly status: IcsEventStatus;
  readonly allDay: boolean;
  readonly start: IcalTime;
  readonly startZone: Zone;
  /** Days for all-day events, milliseconds otherwise. */
  readonly duration: number;
  /** The overridden occurrence, for a RECURRENCE-ID exception. */
  readonly recurrenceId: { readonly time: IcalTime; readonly zone: Zone } | undefined;
  /** Set on a master with RRULE or RDATE. */
  readonly expansion: ICAL.Event | undefined;
}

export interface ParsedCalendar {
  readonly events: ReadonlyArray<ParsedEvent>;
  /** VEVENTs the feed holds, including ones skipped as unreadable. */
  readonly eventCount: number;
  readonly skipped: number;
}

export interface IcsOccurrence {
  readonly uid: string;
  /** Identifies the occurrence within its UID: an instant, a day, or `single`. */
  readonly occurrenceKey: string;
  readonly title: string;
  readonly location: string | undefined;
  readonly description: string | undefined;
  readonly url: string | undefined;
  readonly private: boolean;
  readonly meetingUrl: string | undefined;
  readonly status: Exclude<IcsEventStatus, "cancelled">;
  readonly allDay: boolean;
  /** `YYYY-MM-DD` when `allDay`, else ISO instants. `end` is exclusive. */
  readonly start: string;
  readonly end: string;
  readonly recurring: boolean;
  /** For sorting: the start instant, or the day's start in the requested zone. */
  readonly sortKey: number;
}

export class IcsParseError extends Schema.TaggedError<IcsParseError>()("IcsParseError", {
  reason: Schema.Literals(["not-calendar", "unreadable"]),
}) {
  override get message(): string {
    return this.reason === "not-calendar" ? "Not an iCalendar feed." : "Unreadable iCalendar text.";
  }
}

export const isIcsParseError = Schema.is(IcsParseError);

const MAX_TEXT_LENGTH = 2000;
/** Steps one recurring event may take through its rule in a single expansion. */
const MAX_RECURRENCE_STEPS = 50_000;
const DAY_MS = 86_400_000;

// ── Time zones ──────────────────────────────────────────────────────────────

const formatters = new Map<string, Intl.DateTimeFormat | null>();

function formatterFor(timeZone: string): Intl.DateTimeFormat | null {
  const cached = formatters.get(timeZone);
  if (cached !== undefined) return cached;
  let formatter: Intl.DateTimeFormat | null;
  try {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  } catch {
    formatter = null;
  }
  if (formatters.size > 500) formatters.clear();
  formatters.set(timeZone, formatter);
  return formatter;
}

export function isKnownTimeZone(timeZone: string): boolean {
  return formatterFor(timeZone) !== null;
}

/** The server's own zone, for requests that name none. */
export function defaultTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

function offsetAt(epochMs: number, formatter: Intl.DateTimeFormat): number {
  const parts: Record<string, number> = {};
  for (const part of formatter.formatToParts(epochMs)) {
    if (part.type !== "literal") parts[part.type] = Number(part.value);
  }
  const asUtc = Date.UTC(
    parts.year!,
    parts.month! - 1,
    parts.day!,
    parts.hour! % 24,
    parts.minute!,
    parts.second!,
  );
  return asUtc - Math.floor(epochMs / 1000) * 1000;
}

/** The instant a wall-clock time (given as if it were UTC) names in `timeZone`. */
function wallTimeToEpoch(wallAsUtcMs: number, timeZone: string): number {
  const formatter = formatterFor(timeZone);
  if (formatter === null) return wallAsUtcMs;
  const first = offsetAt(wallAsUtcMs, formatter);
  const guess = wallAsUtcMs - first;
  const second = offsetAt(guess, formatter);
  return second === first ? guess : wallAsUtcMs - second;
}

// Outlook and Exchange feeds name Windows zones; these are the common ones. Feeds that use others
// almost always embed a VTIMEZONE, which is the fallback.
const WINDOWS_ZONES: Readonly<Record<string, string>> = {
  "Dateline Standard Time": "Etc/GMT+12",
  "Hawaiian Standard Time": "Pacific/Honolulu",
  "Alaskan Standard Time": "America/Anchorage",
  "Pacific Standard Time": "America/Los_Angeles",
  "US Mountain Standard Time": "America/Phoenix",
  "Mountain Standard Time": "America/Denver",
  "Central Standard Time": "America/Chicago",
  "Canada Central Standard Time": "America/Regina",
  "Central America Standard Time": "America/Guatemala",
  "Mexico Standard Time": "America/Mexico_City",
  "Central Standard Time (Mexico)": "America/Mexico_City",
  "Eastern Standard Time": "America/New_York",
  "US Eastern Standard Time": "America/Indianapolis",
  "Atlantic Standard Time": "America/Halifax",
  "Newfoundland Standard Time": "America/St_Johns",
  "E. South America Standard Time": "America/Sao_Paulo",
  "Argentina Standard Time": "America/Buenos_Aires",
  "SA Pacific Standard Time": "America/Bogota",
  UTC: "UTC",
  "Coordinated Universal Time": "UTC",
  "GMT Standard Time": "Europe/London",
  "Greenwich Standard Time": "Atlantic/Reykjavik",
  "W. Europe Standard Time": "Europe/Berlin",
  "Central Europe Standard Time": "Europe/Budapest",
  "Central European Standard Time": "Europe/Warsaw",
  "Romance Standard Time": "Europe/Paris",
  "E. Europe Standard Time": "Europe/Chisinau",
  "FLE Standard Time": "Europe/Kiev",
  "GTB Standard Time": "Europe/Bucharest",
  "Turkey Standard Time": "Europe/Istanbul",
  "Israel Standard Time": "Asia/Jerusalem",
  "South Africa Standard Time": "Africa/Johannesburg",
  "Egypt Standard Time": "Africa/Cairo",
  "Russian Standard Time": "Europe/Moscow",
  "Arabian Standard Time": "Asia/Dubai",
  "Arab Standard Time": "Asia/Riyadh",
  "Iran Standard Time": "Asia/Tehran",
  "Pakistan Standard Time": "Asia/Karachi",
  "India Standard Time": "Asia/Kolkata",
  "Nepal Standard Time": "Asia/Katmandu",
  "Bangladesh Standard Time": "Asia/Dhaka",
  "SE Asia Standard Time": "Asia/Bangkok",
  "China Standard Time": "Asia/Shanghai",
  "Singapore Standard Time": "Asia/Singapore",
  "Taipei Standard Time": "Asia/Taipei",
  "W. Australia Standard Time": "Australia/Perth",
  "Tokyo Standard Time": "Asia/Tokyo",
  "Korea Standard Time": "Asia/Seoul",
  "Cen. Australia Standard Time": "Australia/Adelaide",
  "AUS Central Standard Time": "Australia/Darwin",
  "E. Australia Standard Time": "Australia/Brisbane",
  "AUS Eastern Standard Time": "Australia/Sydney",
  "New Zealand Standard Time": "Pacific/Auckland",
};

/** `YYYY-MM-DDTHH:mm` for an instant as the wall clock in `timeZone` shows it. */
export function formatWallTime(epochMs: number, timeZone: string): string {
  const formatter = formatterFor(timeZone);
  if (formatter === null) return DateTime.formatIso(DateTime.makeUnsafe(epochMs)).slice(0, 16);
  const offset = offsetAt(epochMs, formatter);
  return DateTime.formatIso(DateTime.makeUnsafe(epochMs + offset)).slice(0, 16);
}

/** The IANA zone a TZID names, if Intl knows it directly, by a path suffix, or as a Windows name. */
export function ianaTimeZone(tzid: string): string | undefined {
  const name = tzid.trim().replace(/^"|"$/g, "");
  if (name === "") return undefined;
  const windows = WINDOWS_ZONES[name];
  if (windows !== undefined) return windows;
  // Bare abbreviations like "EST" are ambiguous outside Intl's fixed table; only accept
  // names with a region, UTC, or GMT offsets.
  const plausible = (candidate: string) =>
    (candidate.includes("/") || candidate === "UTC" || candidate === "GMT") &&
    isKnownTimeZone(candidate);
  if (plausible(name)) return name;
  // Vendor prefixes such as "/mozilla.org/20050126_1/America/New_York".
  const segments = name.split("/").filter((segment) => segment !== "");
  for (let take = Math.min(3, segments.length); take >= 2; take--) {
    const candidate = segments.slice(-take).join("/");
    if (plausible(candidate)) return candidate;
  }
  return undefined;
}

// ── Time values ─────────────────────────────────────────────────────────────

function wallAsUtc(time: IcalTime): number {
  return Date.UTC(time.year, time.month - 1, time.day, time.hour, time.minute, time.second);
}

function dayString(time: IcalTime): string {
  return dateFromUtcDays(Date.UTC(time.year, time.month - 1, time.day) / DAY_MS);
}

function dateFromUtcDays(days: number): string {
  return DateTime.formatIsoDateUtc(DateTime.makeUnsafe(days * DAY_MS));
}

/** Whole days since the epoch for a `YYYY-MM-DD` string. */
export function utcDays(date: string): number {
  return (
    Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10))) /
    DAY_MS
  );
}

export function addDays(date: string, days: number): string {
  return dateFromUtcDays(utcDays(date) + days);
}

function zoneOf(property: ICAL.Property | null, time: IcalTime): Zone {
  if (time.zone === ICAL.Timezone.utcTimezone || time.zone?.tzid === "UTC") return { kind: "utc" };
  const tzid = property?.getParameter("tzid");
  if (typeof tzid === "string" && tzid !== "") {
    const timeZone = ianaTimeZone(tzid);
    if (timeZone !== undefined) return { kind: "iana", timeZone };
    if (time.zone !== undefined && time.zone !== ICAL.Timezone.localTimezone) {
      return { kind: "embedded" };
    }
  }
  return { kind: "floating" };
}

function instantOf(time: IcalTime, zone: Zone, floatingTimeZone: string): number {
  switch (zone.kind) {
    case "utc":
      return wallAsUtc(time);
    case "iana":
      return wallTimeToEpoch(wallAsUtc(time), zone.timeZone);
    case "embedded":
      return time.toUnixTime() * 1000;
    case "floating":
      return wallTimeToEpoch(wallAsUtc(time), floatingTimeZone);
  }
}

function timeValue(component: IcalComponent, name: string) {
  const property = component.getFirstProperty(name);
  const value = property?.getFirstValue();
  return value instanceof ICAL.Time ? { property, time: value } : undefined;
}

function textValue(component: IcalComponent, name: string): string | undefined {
  const value = component.getFirstPropertyValue(name);
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (trimmed === "") return undefined;
  return trimmed.length > MAX_TEXT_LENGTH ? `${trimmed.slice(0, MAX_TEXT_LENGTH - 1)}…` : trimmed;
}

function statusOf(component: IcalComponent): IcsEventStatus {
  const value = component.getFirstPropertyValue("status");
  const status = typeof value === "string" ? value.trim().toUpperCase() : "";
  return status === "CANCELLED" ? "cancelled" : status === "TENTATIVE" ? "tentative" : "confirmed";
}

function isPrivate(component: IcalComponent): boolean | undefined {
  const value = component.getFirstPropertyValue("class");
  return typeof value === "string" ? /^(private|confidential)$/i.test(value.trim()) : undefined;
}

// ── Parsing ─────────────────────────────────────────────────────────────────

function readEvent(component: IcalComponent): ParsedEvent | undefined {
  const start = timeValue(component, "dtstart");
  if (start === undefined) return undefined;
  const allDay = start.time.isDate;
  const startZone = zoneOf(start.property, start.time);
  const end = timeValue(component, "dtend");
  const durationValue = component.getFirstPropertyValue("duration");
  let duration: number;
  if (allDay) {
    const startDay = utcDays(dayString(start.time));
    if (end !== undefined) duration = utcDays(dayString(end.time)) - startDay;
    else if (durationValue instanceof ICAL.Duration)
      duration = Math.floor(durationValue.toSeconds() / 86_400);
    else duration = 1;
    // A zero or negative span still covers its first day.
    duration = Math.max(1, duration);
  } else {
    // Instants in UTC terms: offsets cancel for same-zone pairs, and differ when zones differ.
    const reference = "UTC";
    const startMs = instantOf(start.time, startZone, reference);
    if (end !== undefined) {
      duration = instantOf(end.time, zoneOf(end.property, end.time), reference) - startMs;
    } else if (durationValue instanceof ICAL.Duration) {
      duration = durationValue.toSeconds() * 1000;
    } else duration = 0;
    duration = Math.max(0, duration);
  }
  const recurrence = timeValue(component, "recurrence-id");
  const uidValue = component.getFirstPropertyValue("uid");
  const uid =
    typeof uidValue === "string" && uidValue.trim() !== ""
      ? uidValue.trim().slice(0, 300)
      : `${dayString(start.time)}:${textValue(component, "summary") ?? ""}`.slice(0, 300);
  const recurring =
    recurrence === undefined && (component.hasProperty("rrule") || component.hasProperty("rdate"));
  return {
    uid,
    title: textValue(component, "summary") ?? "",
    location: textValue(component, "location"),
    description: textValue(component, "description"),
    url: textValue(component, "url"),
    private: isPrivate(component),
    // The whole text, because a long description is cut before the link some services put last.
    meetingUrl: findMeetingUrl(
      ["x-google-conference", "x-microsoft-skypeteamsmeetingurl", "url", "location", "description"]
        .map((name) => component.getFirstPropertyValue(name))
        .filter((value) => typeof value === "string"),
    ),
    status: statusOf(component),
    allDay,
    start: start.time,
    startZone,
    duration,
    recurrenceId:
      recurrence === undefined
        ? undefined
        : { time: recurrence.time, zone: zoneOf(recurrence.property, recurrence.time) },
    // `exceptions: []` keeps ical.js from relating every RECURRENCE-ID in the feed to this
    // master; exceptions are matched by UID during expansion instead.
    expansion: recurring ? new ICAL.Event(component, { exceptions: [] }) : undefined,
  };
}

/** Folded lines, escapes, and stray blank lines are tolerated; a feed with no VCALENDAR is not. */
export function parseIcs(text: string): ParsedCalendar {
  const cleaned = text
    .replace(/^﻿/, "")
    .split(/\r?\n|\r/)
    .filter((line) => line.trim() !== "")
    .join("\r\n");
  if (!/^BEGIN:VCALENDAR/i.test(cleaned.trimStart()))
    throw new IcsParseError({ reason: "not-calendar" });
  let parsed: unknown;
  try {
    parsed = ICAL.parse(cleaned);
  } catch {
    throw new IcsParseError({ reason: "unreadable" });
  }
  const roots = (
    Array.isArray(parsed) && Array.isArray(parsed[0]) ? parsed : [parsed]
  ) as ReadonlyArray<ConstructorParameters<typeof ICAL.Component>[0]>;
  const events: Array<ParsedEvent> = [];
  let eventCount = 0;
  let skipped = 0;
  for (const root of roots) {
    const calendar = new ICAL.Component(root);
    if (calendar.name !== "vcalendar") throw new IcsParseError({ reason: "not-calendar" });
    for (const component of calendar.getAllSubcomponents("vevent")) {
      eventCount++;
      try {
        const event = readEvent(component);
        if (event === undefined) skipped++;
        else events.push(event);
      } catch {
        skipped++;
      }
    }
  }
  return { events, eventCount, skipped };
}

// ── Expansion ───────────────────────────────────────────────────────────────

export interface ExpandOptions {
  /** First day, inclusive, `YYYY-MM-DD` in `timeZone`. */
  readonly startDate: string;
  /** Day after the last, exclusive. */
  readonly endDate: string;
  /** Bounds the days and reads floating times. */
  readonly timeZone: string;
}

function occurrenceKey(time: IcalTime, zone: Zone, timeZone: string): string {
  return time.isDate ? dayString(time) : String(instantOf(time, zone, timeZone));
}

/** Every occurrence overlapping the range, unsorted; cancelled ones and overridden ones are left out. */
export function expandIcs(
  calendar: ParsedCalendar,
  { startDate, endDate, timeZone }: ExpandOptions,
): Array<IcsOccurrence> {
  const rangeStart = wallTimeToEpoch(utcDays(startDate) * DAY_MS, timeZone);
  const rangeEnd = wallTimeToEpoch(utcDays(endDate) * DAY_MS, timeZone);
  // Occurrences replaced by a RECURRENCE-ID exception, per UID.
  const overridden = new Map<string, Set<string>>();
  for (const event of calendar.events) {
    if (event.recurrenceId === undefined) continue;
    const keys = overridden.get(event.uid) ?? new Set<string>();
    keys.add(occurrenceKey(event.recurrenceId.time, event.recurrenceId.zone, timeZone));
    overridden.set(event.uid, keys);
  }
  // A moved occurrence that doesn't say so itself is as private as its series.
  const privateSeries = new Set(
    calendar.events
      .filter((event) => event.recurrenceId === undefined && event.private)
      .map((event) => event.uid),
  );
  const results: Array<IcsOccurrence> = [];
  const emit = (event: ParsedEvent, start: IcalTime, key: string, recurring: boolean) => {
    if (event.status === "cancelled") return;
    const base = {
      uid: event.uid,
      occurrenceKey: key,
      title: event.title,
      location: event.location,
      description: event.description,
      url: event.url,
      private: event.private ?? privateSeries.has(event.uid),
      meetingUrl: event.meetingUrl,
      status: event.status,
      recurring,
    };
    if (event.allDay) {
      const first = dayString(start);
      const last = addDays(first, event.duration);
      if (first < endDate && last > startDate) {
        results.push({
          ...base,
          allDay: true,
          start: first,
          end: last,
          sortKey: wallTimeToEpoch(utcDays(first) * DAY_MS, timeZone),
        });
      }
      return;
    }
    const startMs = instantOf(start, event.startZone, timeZone);
    const endMs = startMs + event.duration;
    const overlaps =
      event.duration > 0
        ? startMs < rangeEnd && endMs > rangeStart
        : startMs >= rangeStart && startMs < rangeEnd;
    if (overlaps) {
      results.push({
        ...base,
        allDay: false,
        start: DateTime.formatIso(DateTime.makeUnsafe(startMs)),
        end: DateTime.formatIso(DateTime.makeUnsafe(endMs)),
        sortKey: startMs,
      });
    }
  };
  for (const event of calendar.events) {
    if (event.recurrenceId !== undefined) {
      emit(
        event,
        event.start,
        occurrenceKey(event.recurrenceId.time, event.recurrenceId.zone, timeZone),
        true,
      );
      continue;
    }
    if (event.expansion === undefined) {
      emit(event, event.start, "single", false);
      continue;
    }
    const skip = overridden.get(event.uid);
    let steps = 0;
    try {
      const iterator = event.expansion.iterator();
      for (; steps < MAX_RECURRENCE_STEPS; steps++) {
        const next = iterator.next();
        if (!next) break;
        if (
          event.allDay
            ? dayString(next) >= endDate
            : instantOf(next, event.startZone, timeZone) >= rangeEnd
        )
          break;
        const key = occurrenceKey(next, event.startZone, timeZone);
        if (skip?.has(key)) continue;
        emit(event, next, key, true);
      }
    } catch {
      // A rule ical.js cannot iterate still shows its first occurrence.
      if (steps === 0) {
        emit(event, event.start, occurrenceKey(event.start, event.startZone, timeZone), true);
      }
    }
  }
  return results;
}
