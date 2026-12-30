import type { UpcomingEvent } from "@weave/contracts";
import { meetingKey } from "@weave/shared/nextEvent";
import { describe, expect, it } from "vite-plus/test";

import { meetingReminder, seriesOf, type ReminderState } from "./meetingReminder.ts";

const START = 1_798_621_200_000;
const after = (minutes: number) => START + minutes * 60_000;
const meeting = (name: string, start = 0, length = 30): UpcomingEvent => ({
  id: `office/${name}@acme/1798621200000`,
  title: name,
  start: after(start),
  end: after(start + length),
  tentative: false,
  private: false,
  calendar: "Office",
  color: "#3b82f6",
  meetingUrl: "https://meet.google.com/abc-defg-hij",
});
const nothing: ReminderState = {
  answered: new Set(),
  snoozed: {},
  silenced: new Set(),
  card: null,
};
const standup = meeting("standup");
const at = (minutes: number, state: Partial<ReminderState> = {}, events = [standup]) => {
  const reminder = meetingReminder(events, { ...nothing, ...state }, after(minutes));
  return { ...reminder, titles: reminder.events.map(({ title }) => title) };
};

describe("meetingReminder", () => {
  it("comes at the start with a sound, and wakes for it", () => {
    expect(at(-1)).toMatchObject({ titles: [], card: null, sound: false, nextAt: after(0) });
    expect(at(0)).toMatchObject({ titles: ["standup"], sound: true, nextAt: after(1) });
  });

  it("sounds once more after a minute, then stays in silence until the meeting ends", () => {
    const first = at(0);
    expect(at(0.5, first)).toMatchObject({ titles: ["standup"], sound: false });
    const second = at(1, first);
    expect(second).toMatchObject({ titles: ["standup"], sound: true });
    expect(at(2, second)).toMatchObject({ sound: false, nextAt: after(30) });
    expect(at(29, second)).toMatchObject({ titles: ["standup"], sound: false });
    expect(at(30, second)).toMatchObject({ titles: [], card: null });
  });

  it("never comes late, such as after sleep, but keeps a card that was already up", () => {
    expect(at(4.9).titles).toEqual(["standup"]);
    expect(at(5).titles).toEqual([]);
    expect(at(20, at(0))).toMatchObject({ titles: ["standup"], sound: false });
  });

  it("comes back after a snooze, also later than five minutes after the start", () => {
    const snoozed = { [meetingKey(standup)]: after(7) };
    expect(at(6, { snoozed })).toMatchObject({ titles: [], nextAt: after(7) });
    expect(at(7, { snoozed })).toMatchObject({ titles: ["standup"], sound: true });
    expect(at(12, { snoozed }).titles).toEqual([]);
  });

  it("leaves out answered meetings, silenced series and events without a link", () => {
    expect(at(0, { answered: new Set([meetingKey(standup)]) }).titles).toEqual([]);
    expect(at(0, { silenced: new Set([seriesOf(standup)]) }).titles).toEqual([]);
    const { meetingUrl: _, ...lunch } = meeting("lunch");
    expect(at(0, {}, [lunch]).titles).toEqual([]);
    expect(at(0, {}, [{ ...standup, meetingUrl: "https://" }]).titles).toEqual([]);
  });

  it("reminds again of an answered meeting that moves", () => {
    const answered = new Set([meetingKey(standup)]);
    const moved = { ...standup, start: after(10), end: after(40) };
    expect(at(10, { answered }, [moved]).titles).toEqual(["standup"]);
  });

  it("adds a meeting that starts later to the card, with a sound of its own", () => {
    const silent = at(1, at(0));
    const both = at(3, silent, [standup, meeting("budget", 3)]);
    expect(both).toMatchObject({ titles: ["standup", "budget"], sound: true });
  });
});
