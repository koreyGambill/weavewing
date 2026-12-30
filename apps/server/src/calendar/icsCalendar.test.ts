import { describe, expect, it } from "@effect/vitest";

import { expandIcs, ianaTimeZone, isIcsParseError, parseIcs } from "./icsCalendar.ts";

const ics = (...lines: ReadonlyArray<string>) => lines.join("\r\n");

const FEED = ics(
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "PRODID:-//Acme//Calendar//EN",
  // A custom TZID Intl does not know; only its VTIMEZONE says it is UTC+05:30 all year.
  "BEGIN:VTIMEZONE",
  "TZID:Acme Office Time",
  "BEGIN:STANDARD",
  "DTSTART:19700101T000000",
  "TZOFFSETFROM:+0530",
  "TZOFFSETTO:+0530",
  "END:STANDARD",
  "END:VTIMEZONE",
  // Weekly standup in New York, across the 2026-11-01 DST change, with one EXDATE,
  // one moved occurrence, and one cancelled occurrence.
  "BEGIN:VEVENT",
  "UID:standup@acme",
  "DTSTART;TZID=America/New_York:20261019T090000",
  "DTEND;TZID=America/New_York:20261019T093000",
  "RRULE:FREQ=WEEKLY;BYDAY=MO;COUNT=10",
  "EXDATE;TZID=America/New_York:20261026T090000",
  "SUMMARY:Standup",
  // Folded across lines, with escaped commas, semicolons, and newlines.
  "DESCRIPTION:Agenda: wins\\, blockers\\; next steps\\nJoin at https://meet.e",
  " xample.com/abc",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "UID:standup@acme",
  "RECURRENCE-ID;TZID=America/New_York:20261102T090000",
  "DTSTART;TZID=America/New_York:20261103T150000",
  "DTEND;TZID=America/New_York:20261103T153000",
  "SUMMARY:Standup (moved)",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "UID:standup@acme",
  "RECURRENCE-ID;TZID=America/New_York:20261109T090000",
  "DTSTART;TZID=America/New_York:20261109T090000",
  "DTEND;TZID=America/New_York:20261109T093000",
  "STATUS:CANCELLED",
  "SUMMARY:Standup",
  "END:VEVENT",
  // All-day, three days, ending exclusive on the 6th.
  "BEGIN:VEVENT",
  "UID:offsite@acme",
  "DTSTART;VALUE=DATE:20261103",
  "DTEND;VALUE=DATE:20261106",
  "SUMMARY:Offsite",
  "STATUS:TENTATIVE",
  "END:VEVENT",
  // All-day with no DTEND covers one day.
  "BEGIN:VEVENT",
  "UID:holiday@acme",
  "DTSTART;VALUE=DATE:20261111",
  "SUMMARY:Holiday",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "UID:utc@acme",
  "DTSTART:20261104T170000Z",
  "DURATION:PT1H",
  "SUMMARY:UTC call",
  "END:VEVENT",
  // Floating: read in the requested zone.
  "BEGIN:VEVENT",
  "UID:floating@acme",
  "DTSTART:20261105T080000",
  "DTEND:20261105T090000",
  "SUMMARY:Gym",
  "END:VEVENT",
  // An Outlook Windows zone name with no VTIMEZONE.
  "BEGIN:VEVENT",
  "UID:windows@acme",
  "DTSTART;TZID=Pacific Standard Time:20261105T100000",
  "DTEND;TZID=Pacific Standard Time:20261105T110000",
  "SUMMARY:Outlook meeting",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "UID:embedded@acme",
  "DTSTART;TZID=Acme Office Time:20261106T093000",
  "DTEND;TZID=Acme Office Time:20261106T103000",
  "SUMMARY:Office review",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "UID:cancelled@acme",
  "DTSTART:20261104T120000Z",
  "DTEND:20261104T130000Z",
  "STATUS:CANCELLED",
  "SUMMARY:Cancelled",
  "END:VEVENT",
  "END:VCALENDAR",
  "",
);

const expand = (startDate: string, endDate: string, timeZone = "UTC") =>
  expandIcs(parseIcs(FEED), { startDate, endDate, timeZone })
    .toSorted((a, b) => a.sortKey - b.sortKey)
    .map(({ title, start, end, allDay, status }) => ({ title, start, end, allDay, status }));

describe("parseIcs and expandIcs", () => {
  it("expands a recurring series across DST with EXDATE, a moved occurrence, and a cancellation", () => {
    const standups = expand("2026-10-01", "2026-12-31").filter((event) =>
      event.title.startsWith("Standup"),
    );
    expect(standups.map(({ title, start }) => [title, start])).toEqual([
      ["Standup", "2026-10-19T13:00:00.000Z"],
      // 10-26 is an EXDATE.
      // 11-02 moved to 11-03 15:00 EST; 11-09 cancelled.
      ["Standup (moved)", "2026-11-03T20:00:00.000Z"],
      // After the DST change 09:00 New York is 14:00 UTC.
      ["Standup", "2026-11-16T14:00:00.000Z"],
      ["Standup", "2026-11-23T14:00:00.000Z"],
      ["Standup", "2026-11-30T14:00:00.000Z"],
      ["Standup", "2026-12-07T14:00:00.000Z"],
      ["Standup", "2026-12-14T14:00:00.000Z"],
      ["Standup", "2026-12-21T14:00:00.000Z"],
    ]);
  });

  it("reads all-day, UTC, floating, Windows-zone, and embedded-VTIMEZONE events", () => {
    expect(expand("2026-11-03", "2026-11-07", "Europe/Berlin")).toEqual([
      {
        title: "Offsite",
        start: "2026-11-03",
        end: "2026-11-06",
        allDay: true,
        status: "tentative",
      },
      {
        title: "Standup (moved)",
        start: "2026-11-03T20:00:00.000Z",
        end: "2026-11-03T20:30:00.000Z",
        allDay: false,
        status: "confirmed",
      },
      {
        title: "UTC call",
        start: "2026-11-04T17:00:00.000Z",
        end: "2026-11-04T18:00:00.000Z",
        allDay: false,
        status: "confirmed",
      },
      {
        // Floating 08:00 in Berlin (UTC+1).
        title: "Gym",
        start: "2026-11-05T07:00:00.000Z",
        end: "2026-11-05T08:00:00.000Z",
        allDay: false,
        status: "confirmed",
      },
      {
        title: "Outlook meeting",
        start: "2026-11-05T18:00:00.000Z",
        end: "2026-11-05T19:00:00.000Z",
        allDay: false,
        status: "confirmed",
      },
      {
        title: "Office review",
        start: "2026-11-06T04:00:00.000Z",
        end: "2026-11-06T05:00:00.000Z",
        allDay: false,
        status: "confirmed",
      },
    ]);
  });

  it("keeps multi-day events on every day they cover and bounds days in the requested zone", () => {
    expect(expand("2026-11-05", "2026-11-06").map((event) => event.title)).toContain("Offsite");
    expect(expand("2026-11-06", "2026-11-07").map((event) => event.title)).not.toContain("Offsite");
    expect(expand("2026-11-11", "2026-11-12").map((event) => event.title)).toEqual(["Holiday"]);
    // 17:00 UTC on 11-04 is already 11-05 in Tokyo.
    expect(expand("2026-11-05", "2026-11-06", "Asia/Tokyo").map((e) => e.title)).toContain(
      "UTC call",
    );
    expect(expand("2026-11-04", "2026-11-05", "Asia/Tokyo").map((e) => e.title)).not.toContain(
      "UTC call",
    );
  });

  it("unfolds lines and unescapes text", () => {
    const [standup] = expandIcs(parseIcs(FEED), {
      startDate: "2026-10-19",
      endDate: "2026-10-20",
      timeZone: "UTC",
    });
    expect(standup?.description).toBe(
      "Agenda: wins, blockers; next steps\nJoin at https://meet.example.com/abc",
    );
    expect(standup?.recurring).toBe(true);
  });

  it("reads the private mark, and a meeting link that the shortened description has lost", () => {
    const event = (...lines: ReadonlyArray<string>) => {
      const feed = ics(
        "BEGIN:VCALENDAR",
        "BEGIN:VEVENT",
        "UID:meeting@acme",
        "DTSTART:20261104T120000Z",
        ...lines,
        "END:VEVENT",
        "END:VCALENDAR",
      );
      const options = { startDate: "2026-11-04", endDate: "2026-11-05", timeZone: "UTC" };
      return expandIcs(parseIcs(feed), options)[0];
    };
    expect(event()).toMatchObject({ private: false, meetingUrl: undefined });
    expect(event("CLASS:PUBLIC")?.private).toBe(false);
    expect(event("CLASS:PRIVATE")?.private).toBe(true);
    expect(event("CLASS:Confidential")?.private).toBe(true);
    const long = event(
      `DESCRIPTION:${"Notes ".repeat(500)}https://meet.google.com/abc-defg-hij`,
      "LOCATION:Room Lighthouse",
    );
    expect(long?.description).not.toContain("meet.google.com");
    expect(long?.meetingUrl).toBe("https://meet.google.com/abc-defg-hij");
  });

  it("keeps a moved occurrence of a private series private, unless it says otherwise", () => {
    const moved = (...lines: ReadonlyArray<string>) =>
      expandIcs(
        parseIcs(
          ics(
            "BEGIN:VCALENDAR",
            // The exception may come before its series.
            "BEGIN:VEVENT",
            "UID:doctor@acme",
            "RECURRENCE-ID:20261104T120000Z",
            "DTSTART:20261104T150000Z",
            "SUMMARY:Doctor",
            ...lines,
            "END:VEVENT",
            "BEGIN:VEVENT",
            "UID:doctor@acme",
            "DTSTART:20261104T120000Z",
            "RRULE:FREQ=WEEKLY;COUNT=2",
            "CLASS:PRIVATE",
            "SUMMARY:Doctor",
            "END:VEVENT",
            "END:VCALENDAR",
          ),
        ),
        { startDate: "2026-11-04", endDate: "2026-11-05", timeZone: "UTC" },
      ).map((event) => event.private);
    expect(moved()).toEqual([true]);
    expect(moved("CLASS:PUBLIC")).toEqual([false]);
  });

  it("counts events and skips the unreadable ones", () => {
    const parsed = parseIcs(
      ics(
        "BEGIN:VCALENDAR",
        "BEGIN:VEVENT",
        "UID:no-start",
        "SUMMARY:Missing DTSTART",
        "END:VEVENT",
        "BEGIN:VEVENT",
        "UID:ok",
        "DTSTART:20261104T120000Z",
        "END:VEVENT",
        "END:VCALENDAR",
      ),
    );
    expect(parsed.eventCount).toBe(2);
    expect(parsed.skipped).toBe(1);
  });

  it("rejects text that is not a calendar", () => {
    const failure = (text: string) => {
      try {
        parseIcs(text);
        return undefined;
      } catch (error) {
        return isIcsParseError(error) ? error.reason : "other";
      }
    };
    expect(failure("<html>Sign in</html>")).toBe("not-calendar");
    expect(failure("BEGIN:VCALENDAR\r\nthis line has no colon\r\nEND:VCALENDAR")).toBe(
      "unreadable",
    );
  });

  it("names IANA zones from vendor paths and Windows names, and refuses unknown names", () => {
    expect(ianaTimeZone("/mozilla.org/20050126_1/America/New_York")).toBe("America/New_York");
    expect(ianaTimeZone("W. Europe Standard Time")).toBe("Europe/Berlin");
    expect(ianaTimeZone("Acme Office Time")).toBeUndefined();
  });
});
