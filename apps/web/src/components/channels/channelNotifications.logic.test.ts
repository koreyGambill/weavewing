import type { Channel, ChannelPost } from "@weave/contracts";
import { expect, it } from "vite-plus/test";

import { createChannelNotificationObserver } from "./channelNotifications";

const channel: Channel = {
  id: "00000000-0000-4000-8000-000000000001" as Channel["id"],
  kind: "alerts",
  slug: "alerts",
  name: "Alerts",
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

it("presents channel arrivals once while honoring suppression and legacy delivery", () => {
  const observe = createChannelNotificationObserver();
  expect(observe(channel, [post(1)])).toEqual([]);
  const posts = [
    post(4),
    post(3, { notificationSuppressed: true }),
    post(2, {
      author: { kind: "system", id: "task:existing-task" },
      alert: {
        repeatCount: 0,
        importance: "important",
        dismissedAt: null,
        threadId: null,
        snoozedUntil: null,
      },
    }),
  ];
  expect(observe(channel, posts)).toEqual([posts[0]]);
  expect(observe(channel, posts)).toEqual([]);
  expect(
    observe({ ...channel, settings: { ...channel.settings, unreadDot: "muted" } }, [post(5)]),
  ).toEqual([]);
});
