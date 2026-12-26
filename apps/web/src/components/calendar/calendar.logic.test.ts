import type { CalendarEvent } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  eventDayKeys,
  eventTimeOnDay,
  eventsByDay,
  monthGridRange,
  nextCalendarColor,
  subscriptionStatusLabel,
  CALENDAR_COLORS,
} from "./calendar.logic";

// Instants built from local wall times, so the cases hold in any test time zone.
const local = (day: number, hour: number, minute = 0) =>
  new Date(2026, 11, day, hour, minute).toISOString();

const event = (overrides: Partial<CalendarEvent>): CalendarEvent => ({
  id: overrides.id ?? "event",
  subscriptionId: "team",
  title: "Event",
  allDay: false,
  start: local(7, 9),
  end: local(7, 10),
  status: "confirmed",
  recurring: false,
  ...overrides,
});

describe("calendar logic", () => {
  it("places events on every local day they cover", () => {
    expect(eventDayKeys(event({}))).toEqual(["2026-12-07"]);
    // All-day ends are exclusive.
    expect(eventDayKeys(event({ allDay: true, start: "2026-12-07", end: "2026-12-10" }))).toEqual([
      "2026-12-07",
      "2026-12-08",
      "2026-12-09",
    ]);
    // A timed event ending at midnight stays on its start day; one past midnight spills over.
    expect(eventDayKeys(event({ start: local(7, 22), end: local(8, 0) }))).toEqual(["2026-12-07"]);
    expect(eventDayKeys(event({ start: local(7, 22), end: local(8, 1) }))).toEqual([
      "2026-12-07",
      "2026-12-08",
    ]);
    // Zero-length events still show on their day.
    expect(eventDayKeys(event({ start: local(7, 9), end: local(7, 9) }))).toEqual(["2026-12-07"]);

    const days = eventsByDay([
      event({ id: "a", allDay: true, start: "2026-12-07", end: "2026-12-09" }),
      event({ id: "b" }),
    ]);
    expect(days.get("2026-12-07")?.map((entry) => entry.id)).toEqual(["a", "b"]);
    expect(days.get("2026-12-08")?.map((entry) => entry.id)).toEqual(["a"]);
  });

  it("describes the part of a multi-day timed event that falls on each day", () => {
    const overnight = event({ start: local(7, 22), end: local(9, 6) });
    expect(eventTimeOnDay(overnight, "2026-12-07").kind).toBe("started");
    expect(eventTimeOnDay(overnight, "2026-12-08").kind).toBe("all-day");
    expect(eventTimeOnDay(overnight, "2026-12-09").kind).toBe("continues");
    expect(eventTimeOnDay(event({}), "2026-12-07").kind).toBe("range");
  });

  it("asks for six whole weeks starting the Sunday on or before the 1st", () => {
    // December 2026 starts on a Tuesday.
    expect(monthGridRange(new Date(2026, 11, 15))).toEqual({
      startDate: "2026-11-29",
      endDate: "2027-01-10",
    });
  });

  it("offers an unused color and words fetch status", () => {
    expect(nextCalendarColor([{ color: CALENDAR_COLORS[0].value }])).toBe(CALENDAR_COLORS[1].value);
    const ago = () => "5 min ago";
    const status = {
      lastRefreshedAt: "2026-12-07T09:00:00.000Z",
      refreshing: false,
      error: null,
      eventCount: 1,
    };
    expect(subscriptionStatusLabel(status, ago)).toEqual({
      tone: "muted",
      text: "Refreshed 5 min ago · 1 event",
    });
    expect(
      subscriptionStatusLabel(
        {
          ...status,
          error: { kind: "http", status: 404, message: "Gone.", at: "2026-12-07T09:05:00.000Z" },
        },
        ago,
      ),
    ).toEqual({ tone: "error", text: "Gone. Showing events from 5 min ago." });
    expect(
      subscriptionStatusLabel({ ...status, lastRefreshedAt: null, eventCount: null }, ago).text,
    ).toBe("Not fetched yet");
  });
});
