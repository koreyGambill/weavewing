import type { CalendarEvent, CalendarSubscription } from "@weave/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  addSilenced,
  announcedEvents,
  eventTimeAndCalendar,
  meetingKey,
  unjoinedFirst,
  upcomingEvents,
} from "./nextEvent.ts";

const NOW = Date.parse("2026-12-30T09:00:00.000Z");
const at = (minutes: number) => DateTime.formatIso(DateTime.makeUnsafe(NOW + minutes * 60_000));

const office: CalendarSubscription = {
  id: "office",
  name: "Office",
  color: "#3b82f6",
  source: { _tag: "Link", masked: "https://calendar.example.com/…" },
  status: { lastRefreshedAt: at(-10), refreshing: false, error: null, eventCount: 1 },
};
const event = (
  title: string,
  start: number,
  end: number,
  overrides: Partial<CalendarEvent> = {},
): CalendarEvent => ({
  id: `office/${title}/single`,
  subscriptionId: "office",
  title,
  allDay: false,
  start: at(start),
  end: at(end),
  status: "confirmed",
  recurring: false,
  private: false,
  ...overrides,
});
const upcoming = (events: ReadonlyArray<CalendarEvent>, subscription = office) =>
  upcomingEvents({ events, subscriptions: [subscription] }, NOW);
const says = (...events: ReadonlyArray<CalendarEvent>) => {
  const announced = announcedEvents(upcoming(events), NOW);
  return announced && `${announced.title} ${announced.when}${announced.soon ? "!" : ""}`;
};

describe("announcedEvents", () => {
  it.each([
    ["an hour before", [event("Standup", 60, 75)], "Standup in 60m"],
    ["not earlier", [event("Standup", 61, 75)], null],
    ["brighter in the last five minutes", [event("Standup", 5, 20)], "Standup in 5m!"],
    ["while it runs", [event("Standup", 0, 15)], "Standup now!"],
    ["for its first ten minutes", [event("Standup", -10, 15)], null],
    ["no longer than it lasts", [event("Standup", -5, 0)], null],
    ["never an all-day event", [event("Holiday", 30, 60, { allDay: true })], null],
    ["the earliest first", [event("Later", 40, 50), event("Standup", 30, 60)], "Standup in 30m"],
    ["several at once", [event("Standup", 30, 45), event("Budget", 30, 60)], "Standup +1 in 30m"],
    [
      "one that began rather than one to come",
      [event("Standup", -2, 15), event("Budget", 3, 60)],
      "Standup now!",
    ],
    ["the one that began last", [event("Standup", -8, 15), event("Budget", -1, 60)], "Budget now!"],
    [
      "a long title cut, the time whole",
      [event("Quarterly planning for the storefront teams", 53, 60)],
      "Quarterly planning for the st… in 53m",
    ],
    ["an untitled event", [event("", 30, 60)], "Untitled event in 30m"],
  ])("announces %s", (_case, events, text) => {
    expect(says(...events)).toBe(text);
  });
});

it("leaves out an event that ended since the list was made", () => {
  const list = upcoming([event("Budget", 1, 3), event("Standup", 1, 16)]);
  expect(announcedEvents(list, NOW + 2 * 60_000)?.title).toBe("Budget +1");
  expect(announcedEvents(list, NOW + 4 * 60_000)?.title).toBe("Standup");
});

it("keeps the other of two meetings in view once the first is joined", () => {
  const both = upcoming([event("Standup", 0, 15), event("Budget", -2, 60)]);
  const joined = new Set([meetingKey(both[0]!)]);
  const announce = (events: typeof both) =>
    announcedEvents(unjoinedFirst(events, joined, NOW), NOW)?.title;
  expect(announce(both)).toBe("Budget");
  expect(announce(both.slice(0, 1))).toBe("Standup");
});

describe("upcomingEvents", () => {
  it("says nothing about a private event but its time, calendar and meeting link", () => {
    const [shown] = upcoming([
      event("Doctor", 30, 60, {
        private: true,
        location: "Clinic",
        description: "Results",
        meetingUrl: "https://zoom.us/j/1",
      }),
    ]);
    expect(shown).toEqual({
      id: "office/Doctor/single",
      title: "Private event",
      start: NOW + 30 * 60_000,
      end: NOW + 60 * 60_000,
      tentative: false,
      private: true,
      calendar: "Office",
      color: "#3b82f6",
      meetingUrl: "https://zoom.us/j/1",
    });
  });

  it("keeps the events of a failing calendar for a day, and says how old they are", () => {
    const failing = (lastRefreshedAt: string | null) => ({
      ...office,
      status: {
        ...office.status,
        lastRefreshedAt,
        error: { kind: "network" as const, message: "Could not reach it.", at: at(0) },
      },
    });
    const events = [event("Standup", 30, 60)];
    expect(upcoming(events, failing(at(-120)))).toMatchObject([{ staleSince: at(-120) }]);
    expect(upcoming(events, failing(at(-24 * 60)))).toEqual([]);
    expect(upcoming(events, failing(null))).toEqual([]);
  });

  it("announces nothing from a server too old to say what is private", () => {
    const { private: _, ...unknown } = event("Doctor", 30, 60);
    expect(upcoming([unknown])).toEqual([]);
  });

  it.each(["https://", "https://zoom.us.example.com/j/1", "javascript:alert(1)"])(
    "drops %s, which leads to no known meeting service",
    (meetingUrl) => {
      expect(upcoming([event("Standup", 30, 60, { meetingUrl })])[0]).not.toHaveProperty(
        "meetingUrl",
      );
    },
  );

  it("marks a tentative event", () => {
    const [shown] = upcoming([event("Standup", 30, 60, { status: "tentative" })]);
    expect(eventTimeAndCalendar(shown!)).toMatch(/ · Office · Tentative$/);
  });
});

it("keeps each silenced series once, and the newest 200", () => {
  expect(addSilenced(["a", "b"], "a")).toEqual(["b", "a"]);
  const many = Array.from({ length: 200 }, (_, index) => `series-${index}`);
  const added = addSilenced(many, "new");
  expect([added.length, added[0], added.at(-1)]).toEqual([200, "series-1", "new"]);
});
