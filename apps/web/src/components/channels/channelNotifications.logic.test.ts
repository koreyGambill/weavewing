import type { Channel, ChannelPost } from "@weave/contracts";
import { expect, it } from "vite-plus/test";

import {
  channelNotificationLabel,
  createChannelNotificationObserver,
} from "./channelNotifications";

const channel: Channel = {
  id: "00000000-0000-4000-8000-000000000001" as Channel["id"],
  kind: "feed",
  slug: "backups",
  name: "Backups",
  latestPostAt: null,
  unreadCount: 0,
  unreadHasIssues: false,
  unacknowledgedCount: 0,
  settings: {
    unreadDot: "list-only",
    notify: "every-post",
    historyDays: 90,
    raiseBell: true,
    mustAcknowledge: true,
  },
};
const post = (id: number, fields?: Partial<ChannelPost>): ChannelPost => ({
  id,
  channelId: channel.id,
  author: { kind: "system", id: "reporter" },
  createdAt: "2026-01-01T00:00:00.000Z",
  title: "Backup report",
  body: "",
  outcome: "none",
  flagged: false,
  acknowledgedAt: null,
  acknowledgedBy: null,
  ...fields,
});

it("presents feed arrivals once and honors notification suppression", () => {
  const observe = createChannelNotificationObserver();
  expect(observe(channel, [post(1)])).toEqual([]);
  const posts = [post(3), post(2, { notificationSuppressed: true })];
  expect(observe(channel, posts)).toEqual([posts[0]]);
  expect(observe(channel, posts)).toEqual([]);
  expect(
    observe({ ...channel, settings: { ...channel.settings, unreadDot: "muted" } }, [post(4)]),
  ).toEqual([]);
});

it("leaves every Alerts post to the legacy notification watcher", () => {
  const observe = createChannelNotificationObserver();
  const alerts = { ...channel, kind: "alerts" as const };
  expect(observe(alerts, [post(1)])).toEqual([]);
  expect(observe(alerts, [post(2), post(1)])).toEqual([]);
});

it.each([
  ["alert", "critical", "P0"],
  ["alert", "warning", "P1"],
  ["alert", "info", "Alert"],
  ["post", "critical", "Failed"],
  ["post", "warning", "Warning"],
  ["post", "info", "Channel post"],
] as const)("labels a %s toast of %s severity %s", (source, severity, label) => {
  expect(channelNotificationLabel(source, severity)).toBe(label);
});
