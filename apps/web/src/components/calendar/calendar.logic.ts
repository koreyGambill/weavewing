import type { CalendarEvent, CalendarSubscription } from "@weave/contracts";

/** Colors offered for a new subscription, in order; readable on light and dark themes. */
export const CALENDAR_COLORS = [
  { name: "Blue", value: "#3b82f6" },
  { name: "Green", value: "#10b981" },
  { name: "Amber", value: "#f59e0b" },
  { name: "Red", value: "#ef4444" },
  { name: "Violet", value: "#8b5cf6" },
  { name: "Pink", value: "#ec4899" },
  { name: "Teal", value: "#14b8a6" },
  { name: "Gray", value: "#64748b" },
] as const;

/** The first offered color no subscription uses yet, else the first. */
export function nextCalendarColor(
  subscriptions: ReadonlyArray<Pick<CalendarSubscription, "color">>,
) {
  const used = new Set(subscriptions.map((entry) => entry.color.toLowerCase()));
  return (CALENDAR_COLORS.find((color) => !used.has(color.value)) ?? CALENDAR_COLORS[0]).value;
}

/** `YYYY-MM-DD` for a local calendar day. */
export function localDateKey(day: Date): string {
  const month = String(day.getMonth() + 1).padStart(2, "0");
  const date = String(day.getDate()).padStart(2, "0");
  return `${day.getFullYear()}-${month}-${date}`;
}

function dateFromKey(key: string): Date {
  return new Date(Number(key.slice(0, 4)), Number(key.slice(5, 7)) - 1, Number(key.slice(8, 10)));
}

function addLocalDays(day: Date, days: number): Date {
  return new Date(day.getFullYear(), day.getMonth(), day.getDate() + days);
}

/**
 * The days the month grid shows for `month`: whole weeks from the one holding the 1st, six weeks
 * at most, as the range to ask the server for. `endDate` is exclusive.
 */
export function monthGridRange(month: Date): { startDate: string; endDate: string } {
  const first = new Date(month.getFullYear(), month.getMonth(), 1);
  const start = addLocalDays(first, -first.getDay());
  return { startDate: localDateKey(start), endDate: localDateKey(addLocalDays(start, 42)) };
}

/** Local days an event covers, as `YYYY-MM-DD`; a timed event ending at midnight leaves that day out. */
export function eventDayKeys(event: Pick<CalendarEvent, "allDay" | "start" | "end">): string[] {
  let first: Date;
  let lastExclusive: Date;
  if (event.allDay) {
    first = dateFromKey(event.start);
    lastExclusive = dateFromKey(event.end);
  } else {
    const start = new Date(event.start);
    const end = new Date(event.end);
    first = new Date(start.getFullYear(), start.getMonth(), start.getDate());
    // An event that ends exactly at midnight, or has no length, ends on its start's day.
    const endsAt = end.getTime() > start.getTime() ? new Date(end.getTime() - 1) : start;
    lastExclusive = addLocalDays(
      new Date(endsAt.getFullYear(), endsAt.getMonth(), endsAt.getDate()),
      1,
    );
  }
  const keys: string[] = [];
  for (let day = first; day < lastExclusive && keys.length < 400; day = addLocalDays(day, 1)) {
    keys.push(localDateKey(day));
  }
  return keys.length === 0 ? [localDateKey(first)] : keys;
}

/** Events grouped by local day, each day keeping the server's order. */
export function eventsByDay(
  events: ReadonlyArray<CalendarEvent>,
): ReadonlyMap<string, ReadonlyArray<CalendarEvent>> {
  const days = new Map<string, CalendarEvent[]>();
  for (const event of events) {
    for (const key of eventDayKeys(event)) {
      const list = days.get(key);
      if (list) list.push(event);
      else days.set(key, [event]);
    }
  }
  return days;
}

export type EventTimeLabel =
  | { readonly kind: "all-day" }
  | { readonly kind: "range"; readonly start: Date; readonly end: Date }
  | { readonly kind: "continues"; readonly end: Date | null }
  | { readonly kind: "started"; readonly start: Date };

/**
 * How a day's agenda describes an event's time: all day, its range on that day, or the part of a
 * multi-day event that falls on it.
 */
export function eventTimeOnDay(
  event: Pick<CalendarEvent, "allDay" | "start" | "end">,
  dayKey: string,
): EventTimeLabel {
  if (event.allDay) return { kind: "all-day" };
  const start = new Date(event.start);
  const end = new Date(event.end);
  const startsToday = localDateKey(start) === dayKey;
  const lastDay = eventDayKeys(event).at(-1);
  const endsToday = lastDay === dayKey;
  if (startsToday && endsToday) return { kind: "range", start, end };
  if (startsToday) return { kind: "started", start };
  if (endsToday) return { kind: "continues", end };
  return { kind: "all-day" };
}

export type SubscriptionStatusLabel =
  | { readonly tone: "muted"; readonly text: string }
  | { readonly tone: "error"; readonly text: string };

/** One line about a subscription's last fetch, for Settings and the view. */
export function subscriptionStatusLabel(
  status: CalendarSubscription["status"],
  formatAgo: (iso: string) => string,
): SubscriptionStatusLabel {
  if (status.refreshing) return { tone: "muted", text: "Refreshing…" };
  if (status.error) {
    const kept =
      status.lastRefreshedAt === null
        ? ""
        : ` Showing events from ${formatAgo(status.lastRefreshedAt)}.`;
    return { tone: "error", text: `${status.error.message}${kept}` };
  }
  if (status.lastRefreshedAt === null) return { tone: "muted", text: "Not fetched yet" };
  const count =
    status.eventCount === null
      ? ""
      : ` · ${status.eventCount} ${status.eventCount === 1 ? "event" : "events"}`;
  return { tone: "muted", text: `Refreshed ${formatAgo(status.lastRefreshedAt)}${count}` };
}
