import type { CalendarAgenda, UpcomingEvent } from "@weave/contracts";

import { isMeetingUrl } from "./meetingUrl.ts";

const CLOCK = new Intl.DateTimeFormat([], { hour: "numeric", minute: "2-digit" });
const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
/** How long before its start an event is announced. */
const ANNOUNCE_MS = 60 * MINUTE_MS;
const SOON_MS = 5 * MINUTE_MS;
/** How long a running event is announced, unless it ends sooner. */
const RUNNING_MS = 10 * MINUTE_MS;

/**
 * The agenda's timed events that are not over, as they may be shown to anyone who sees the screen.
 * A calendar that has not answered for a day is left out, because its times may no longer hold, and
 * so is an event whose server is too old to say whether it is private.
 */
export function upcomingEvents(
  { events, subscriptions }: Pick<CalendarAgenda, "events" | "subscriptions">,
  now: number,
): ReadonlyArray<UpcomingEvent> {
  const calendars = new Map(
    subscriptions
      .filter(({ status }) => now - Date.parse(status.lastRefreshedAt ?? "") < DAY_MS)
      .map((entry) => [entry.id, entry]),
  );
  return events.flatMap((event): UpcomingEvent[] => {
    const calendar = calendars.get(event.subscriptionId);
    const start = Date.parse(event.start);
    const end = Date.parse(event.end);
    if (event.allDay || event.private === undefined || !calendar || !(end > now)) return [];
    const { lastRefreshedAt, error } = calendar.status;
    return [
      {
        id: event.id,
        title: event.private ? "Private event" : event.title || "Untitled event",
        start,
        end,
        tentative: event.status === "tentative",
        private: event.private,
        calendar: calendar.name,
        color: calendar.color,
        ...(event.location && !event.private ? { place: event.location } : {}),
        ...(event.meetingUrl && isMeetingUrl(event.meetingUrl)
          ? { meetingUrl: event.meetingUrl }
          : {}),
        ...(error && lastRefreshedAt ? { staleSince: lastRefreshedAt } : {}),
      },
    ];
  });
}

/** Names one event at one time, so one that moves counts as new. */
export const meetingKey = ({ id, start }: Pick<UpcomingEvent, "id" | "start">) => `${id}@${start}`;

/** A joined meeting gives way to another one, so joining the first of two never hides the second. */
export function unjoinedFirst(
  events: ReadonlyArray<UpcomingEvent>,
  joined: ReadonlySet<string>,
  now: number,
): ReadonlyArray<UpcomingEvent> {
  const others = events.filter((event) => !joined.has(meetingKey(event)));
  return announcedEvents(others, now) ? others : events;
}

export interface AnnouncedEvents {
  /** Everything that starts at the same moment, never empty. */
  readonly events: ReadonlyArray<UpcomingEvent>;
  /** The first event's title, cut to a readable length, and "+1" for another at the same time. */
  readonly title: string;
  /** "53m", or "now". */
  readonly time: string;
  /** "in 53m", or "now". */
  readonly when: string;
  /** It runs, or starts within five minutes. */
  readonly soon: boolean;
}

function cut(title: string, length: number): string {
  const characters = [...title];
  return characters.length > length
    ? `${characters
        .slice(0, length - 1)
        .join("")
        .trimEnd()}…`
    : title;
}

/** What to announce now: the event that began last, otherwise the next one within the hour. */
export function announcedEvents(
  events: ReadonlyArray<UpcomingEvent>,
  now: number,
  titleLength = 30,
): AnnouncedEvents | null {
  const running = events
    .filter(({ start, end }) => start <= now && now < Math.min(end, start + RUNNING_MS))
    .map(({ start }) => start);
  const coming = events
    .filter(({ start }) => start > now && start - now <= ANNOUNCE_MS)
    .map(({ start }) => start);
  const start = running.length > 0 ? Math.max(...running) : Math.min(...coming);
  const announced = events.filter((event) => event.start === start && event.end > now);
  const first = announced[0];
  if (!first) return null;
  const more = announced.length > 1 ? ` +${announced.length - 1}` : "";
  const time = start <= now ? "now" : `${Math.ceil((start - now) / MINUTE_MS)}m`;
  return {
    events: announced,
    title: `${cut(first.title, titleLength)}${more}`,
    time,
    when: start <= now ? time : `in ${time}`,
    soon: start - now <= SOON_MS,
  };
}

/** "10:00 – 10:15", in the reader's own time and notation. */
export const eventTime = ({ start, end }: Pick<UpcomingEvent, "start" | "end">) =>
  `${CLOCK.format(start)} – ${CLOCK.format(end)}`;

/** "10:00 – 10:15 · Office". */
export function eventTimeAndCalendar(event: UpcomingEvent): string {
  return [eventTime(event), event.calendar, ...(event.tentative ? ["Tentative"] : [])].join(" · ");
}

/** Adds a series to those that never remind, each once; the oldest go when the list is long. */
export const addSilenced = (
  silenced: ReadonlyArray<string>,
  series: string,
): ReadonlyArray<string> => [...silenced.filter((known) => known !== series), series].slice(-200);

/** Names the address a join button opens, except for a private event. */
export function joinLabel(event: Pick<UpcomingEvent, "private">, meetingUrl: string): string {
  return event.private ? "Join" : `Join on ${new URL(meetingUrl).hostname}`;
}
