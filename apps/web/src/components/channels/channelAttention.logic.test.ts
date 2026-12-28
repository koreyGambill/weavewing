import type { Channel } from "@weave/contracts";
import { expect, it } from "vite-plus/test";
import { channelBellAttention } from "./channelAttention";

const alerts: Channel = {
  id: "00000000-0000-4000-8000-000000000001" as Channel["id"],
  kind: "alerts",
  slug: "alerts",
  name: "Alerts",
  latestPostAt: null,
  unreadCount: 3,
  unreadHasIssues: true,
  unacknowledgedCount: 3,
  unacknowledgedAlerts: { urgent: 2, important: 1 },
  settings: {
    raiseBell: true,
    unreadDot: "bell-and-list",
    mustAcknowledge: true,
    notify: "never",
    historyDays: 90,
  },
};

it("counts raised feeds and obeys the bell and mute settings for Alerts", () => {
  const feed: Channel = { ...alerts, kind: "feed", unacknowledgedCount: 4 };
  const routine = { ...feed, settings: { ...feed.settings, mustAcknowledge: false } };
  expect(
    channelBellAttention([
      { ...alerts, settings: { ...alerts.settings, raiseBell: false } },
      { ...alerts, settings: { ...alerts.settings, unreadDot: "muted" } },
      feed,
      routine,
      { ...routine, settings: { ...routine.settings, unreadDot: "list-only" } },
      { ...feed, settings: { ...feed.settings, unreadDot: "muted" } },
    ]),
  ).toEqual({ alerts: 0, pendingPosts: 4, unreadPosts: 6 });
  expect(channelBellAttention([alerts])).toEqual({ alerts: 3, pendingPosts: 0, unreadPosts: 0 });
  expect(
    channelBellAttention([
      {
        ...routine,
        settings: { ...routine.settings, raiseBell: false },
      },
    ]),
  ).toEqual({ alerts: 0, pendingPosts: 0, unreadPosts: 3 });
});
