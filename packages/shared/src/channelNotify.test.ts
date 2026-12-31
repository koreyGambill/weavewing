import type { Channel } from "@weave/contracts";
import { expect, it } from "vite-plus/test";

import {
  isNotifyChoiceLocked,
  notifyChoice,
  popUpsLeaveOutOrdinary,
  postsForButton,
  savedNotifySettings,
  withNotifyChoice,
} from "./channelNotify.ts";

type Settings = Channel["settings"];
const stored = (
  unreadDot: Settings["unreadDot"],
  notify: Settings["notify"],
  fields?: Partial<Settings>,
): Settings => ({
  unreadDot,
  notify,
  historyDays: 90,
  raiseBell: false,
  mustAcknowledge: false,
  ...fields,
});

// What a channel set up before becomes, with 9 unread messages of which 2 are failures or warnings.
it.each([
  // shows, notifies, what counts, pop-ups, at the button before, at the button now
  ["bell-and-list", "never", "all", false, 9, 9],
  ["bell-and-list", "every-post", "all", true, 9, 9],
  ["bell-and-list", "failures-and-warnings", "all", true, 9, 9],
  ["list-only", "never", "me", false, 0, 2],
  ["list-only", "failures-and-warnings", "me", true, 0, 2],
  ["list-only", "every-post", "all", true, 0, 9],
] as const)("reads %s with %s as %s, pop-ups %s", (dot, notify, about, popUps, before, now) => {
  const settings = stored(dot, notify);
  expect(notifyChoice(settings)).toEqual({ about, popUps });
  const channel = { settings, unreadHasIssues: true, newIssueCount: 2 } as Channel;
  expect(postsForButton(channel, 9)).toBe(now);
  // Nothing that counted stops counting.
  expect(now).toBeGreaterThanOrEqual(before);
});

it("tells the one pair whose ordinary messages count without popping up", () => {
  expect(popUpsLeaveOutOrdinary(stored("bell-and-list", "failures-and-warnings"))).toBe(true);
  expect(popUpsLeaveOutOrdinary(stored("list-only", "failures-and-warnings"))).toBe(false);
  expect(popUpsLeaveOutOrdinary(stored("bell-and-list", "every-post"))).toBe(false);
  expect(popUpsLeaveOutOrdinary(stored("bell-and-list", "never"))).toBe(false);
});

it("stores each choice so that it reads the same again, also behind a mute", () => {
  for (const about of ["all", "me"] as const)
    for (const popUps of [true, false])
      for (const settings of [
        stored("bell-and-list", "never"),
        stored("list-only", "every-post", { dotWhenUnmuted: "list-only" }),
        stored("muted", "never", { dotWhenUnmuted: "bell-and-list" }),
        stored("muted", "never"),
      ]) {
        const saved = withNotifyChoice(settings, { about, popUps });
        expect(notifyChoice(saved)).toEqual({ about, popUps });
        expect(saved.unreadDot === "muted").toBe(settings.unreadDot === "muted");
      }
});

it("follows an older app that changes one of the two after a newer one saved a choice", () => {
  const saved = withNotifyChoice(stored("bell-and-list", "never"), { about: "me", popUps: true });
  expect([saved.unreadDot, saved.notify]).toEqual(["list-only", "failures-and-warnings"]);
  const { dotWhenUnmuted: _unknown, ...shown } = saved;
  expect(notifyChoice({ ...shown, notify: "every-post" })).toEqual({ about: "all", popUps: true });
  expect(notifyChoice({ ...shown, notify: "never" })).toEqual({ about: "me", popUps: false });
  expect(notifyChoice({ ...shown, notify: "never", unreadDot: "bell-and-list" })).toEqual({
    about: "all",
    popUps: false,
  });
});

it("saves only what was changed in the form, and leaves a mute alone", () => {
  const dot = (value: "bell-and-list" | "list-only") => ({ dotWhenUnmuted: value });
  const opened = stored("bell-and-list", "never", dot("bell-and-list"));
  const current = stored("muted", "failures-and-warnings", dot("list-only"));
  const untouched = savedNotifySettings(opened, { ...opened, historyDays: 7 }, current);
  expect(untouched).toMatchObject({
    settings: { notify: "failures-and-warnings", unreadDot: "muted", historyDays: 7 },
    keepNotify: true,
    keepUnreadDot: true,
  });

  const chosen = withNotifyChoice(opened, { about: "me", popUps: false });
  expect(savedNotifySettings(opened, chosen, current)).toMatchObject({
    settings: { notify: "never", dotWhenUnmuted: "list-only" },
    keepUnreadDot: true,
  });
  expect(savedNotifySettings(opened, chosen, current)).not.toHaveProperty("keepNotify");
  // An older server has no other field for it.
  const old = stored("bell-and-list", "never");
  expect(
    savedNotifySettings(old, withNotifyChoice(old, { about: "me", popUps: false }), old),
  ).toMatchObject({
    settings: { unreadDot: "list-only" },
    keepUnreadDot: false,
  });
  const oldMute = stored("muted", "never");
  expect(savedNotifySettings(oldMute, oldMute, old)).toEqual({
    settings: old,
    keepUnreadDot: true,
    keepNotify: true,
  });
});

it("locks the choice only behind a mute on an older server", () => {
  const channel = (settings: Settings, newIssueCount?: number) =>
    ({ settings, ...(newIssueCount === undefined ? {} : { newIssueCount }) }) as Channel;
  expect(isNotifyChoiceLocked(channel(stored("muted", "never")))).toBe(true);
  expect(isNotifyChoiceLocked(channel(stored("muted", "never"), 0))).toBe(false);
  expect(isNotifyChoiceLocked(channel(stored("list-only", "never")))).toBe(false);
});

it("counts for the button what the choice is about", () => {
  const channel = (settings: Settings, fields?: Partial<Channel>) =>
    ({ settings, unreadHasIssues: true, ...fields }) as Channel;
  expect(postsForButton(channel(stored("bell-and-list", "never"), { newIssueCount: 2 }), 9)).toBe(
    9,
  );
  expect(postsForButton(channel(stored("list-only", "never"), { newIssueCount: 2 }), 9)).toBe(2);
  expect(postsForButton(channel(stored("list-only", "never")), 9)).toBe(1);
});
