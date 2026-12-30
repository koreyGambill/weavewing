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
  ).toEqual({ alerts: 0, pendingPosts: 4, unreadPosts: 7 });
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

it("counts what must be acknowledged whatever an older version stored for the bell", () => {
  const settings = {
    ...alerts.settings,
    raiseBell: false,
    unreadDot: "list-only" as const,
    dotWhenUnmuted: "list-only" as const,
  };
  const feed: Channel = {
    ...alerts,
    kind: "feed",
    unacknowledgedCount: 4,
    // Their automation has used up its notifications, so they do not pop up.
    unacknowledgedAttentionCount: 0,
    newIssueCount: 0,
    settings,
  };
  expect(channelBellAttention([feed]).pendingPosts).toBe(4);
  const muted = { ...feed, settings: { ...settings, unreadDot: "muted" as const } };
  expect(channelBellAttention([muted]).pendingPosts).toBe(0);
});

it("counts new answers to the user in a channel whose posts show only in the list", () => {
  const quiet = {
    ...alerts,
    unreadHasIssues: false,
    kind: "feed" as const,
    unreadAnswers: { count: 2, postId: 7, answerId: 9 },
    settings: {
      ...alerts.settings,
      raiseBell: false,
      mustAcknowledge: false,
      unreadDot: "list-only" as const,
    },
  };
  expect(channelBellAttention([quiet])).toEqual({ alerts: 0, pendingPosts: 0, unreadPosts: 2 });
  // The server leaves the count out for a muted channel; one muted a moment ago stays silent too.
  const muted = { ...quiet, settings: { ...quiet.settings, unreadDot: "muted" as const } };
  expect(channelBellAttention([muted])).toEqual({ alerts: 0, pendingPosts: 0, unreadPosts: 0 });
});

it("counts what the user has yet to read, not what older apps are told", () => {
  const feed: Channel = {
    ...alerts,
    kind: "feed",
    unreadCount: 1,
    readThroughPostId: 10 as never,
    seenPosts: [],
    unreadPosts: [],
    newPostCount: 2,
    settings: { ...alerts.settings, mustAcknowledge: false },
  };
  expect(channelBellAttention([feed]).unreadPosts).toBe(2);
});
