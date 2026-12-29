import type { Channel } from "@weave/contracts";
import { expect, it } from "vite-plus/test";

import { muteCommand, mutedText, muteMenu, savedUnreadDot } from "./channelMute.ts";

const settings = {
  unreadDot: "list-only",
  notify: "never",
  historyDays: 90,
  raiseBell: false,
  mustAcknowledge: false,
} satisfies Channel["settings"];
const open = { id: "00000000-0000-4000-8000-000000000002" as Channel["id"], settings };
const muted = { ...open, settings: { ...settings, unreadDot: "muted" as const } };
const nowMs = Date.parse("2026-12-01T10:00:00Z");

it("offers to mute at once or for a time, and only to unmute what is muted", () => {
  expect(muteMenu([open], true)).toEqual({
    now: { id: "forever", label: "Mute channel" },
    lengths: [
      { id: "1h", label: "1 hour" },
      { id: "8h", label: "8 hours" },
      { id: "24h", label: "24 hours" },
      { id: "forever", label: "Until I turn it back on" },
    ],
    keepsBanner: false,
  });
  expect(muteMenu([muted], true)).toEqual({
    now: { id: "unmute", label: "Unmute channel" },
    lengths: [],
    keepsBanner: false,
  });
  expect(muteMenu([muted, open], true).now.id).toBe("forever");
  expect(muteMenu([open], false).lengths).toEqual([]);
  const banner = (size: "large" | "off") => ({
    ...open,
    settings: { ...settings, banner: { size, color: "red" as const, priority: "high" as const } },
  });
  expect(muteMenu([open, banner("large")], true).keepsBanner).toBe(true);
  expect(muteMenu([banner("off")], true).keepsBanner).toBe(false);
});

it("sends the end of a mute, or an older server the setting", () => {
  const until = (choice: Parameters<typeof muteCommand>[1]) =>
    muteCommand(open, choice, { hasTimes: true, nowMs });
  expect(until("8h")).toEqual({
    type: "channel.mute",
    channelId: open.id,
    until: "2026-12-01T18:00:00.000Z",
  });
  expect(until("forever")).toMatchObject({ until: "forever" });
  expect(until("unmute")).toMatchObject({ until: null });
  expect(muteCommand(open, "forever", { hasTimes: false, nowMs })).toEqual({
    type: "channel.set-settings",
    channelId: open.id,
    settings: { ...settings, unreadDot: "muted" },
  });
  expect(muteCommand(muted, "unmute", { hasTimes: false, nowMs })).toMatchObject({
    settings: { unreadDot: "bell-and-list" },
  });
});

it("says until when a channel is muted", () => {
  const time = (iso: string) => iso.slice(11, 16);
  expect(mutedText(open, time)).toBeNull();
  expect(mutedText(muted, time)).toBe("Muted");
  expect(mutedText({ ...muted, mutedUntil: "forever" }, time)).toBe("Muted");
  expect(mutedText({ ...muted, mutedUntil: "2026-12-01T14:30:00.000Z" }, time)).toBe(
    "Muted until 14:30",
  );
});

it("does not mute again what ended while its settings were open", () => {
  expect(savedUnreadDot("muted", "muted", "list-only")).toBe("list-only");
  expect(savedUnreadDot("list-only", "list-only", "muted")).toBe("muted");
  expect(savedUnreadDot("muted", "bell-and-list", "muted")).toBe("bell-and-list");
});
