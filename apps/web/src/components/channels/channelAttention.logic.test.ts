import type { Channel } from "@weave/contracts";
import { expect, it } from "vite-plus/test";
import { channelBellAttention, urgentAlertCounts, urgentHeadline } from "./channelAttention";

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

it("counts only raised urgent alerts for the headline", () => {
  const feed: Channel = {
    ...alerts,
    kind: "feed",
    unacknowledgedAlerts: { urgent: 5, important: 0 },
  };
  expect(
    urgentAlertCounts([
      { key: "raised", channel: alerts },
      {
        key: "important",
        channel: { ...alerts, unacknowledgedAlerts: { urgent: 0, important: 4 } },
      },
      { key: "quiet", channel: { ...alerts, settings: { ...alerts.settings, raiseBell: false } } },
      {
        key: "muted",
        channel: { ...alerts, settings: { ...alerts.settings, unreadDot: "muted" } },
      },
      { key: "feed", channel: feed },
    ]),
  ).toEqual(
    new Map([
      ["raised", 2],
      ["important", 0],
    ]),
  );
});

it("keeps a dismissed headline hidden until a channel's urgent alerts outnumber its dismissal", () => {
  const none = new Map<string, number>();
  const at = (...entries: Array<[string, number]>) => new Map(entries);
  expect(urgentHeadline(at(["a", 0]), none)).toEqual({ urgent: 0, target: null, dismissed: none });
  expect(urgentHeadline(at(["a", 0], ["b", 2]), none)).toMatchObject({ urgent: 2, target: "b" });
  // Dismissing two hides the headline while both stay outstanding.
  const two = at(["a", 2]);
  expect(urgentHeadline(at(["a", 2]), two)).toEqual({ urgent: 2, target: null, dismissed: two });
  // Acknowledging one lowers the dismissal so marking it unread brings the headline back.
  expect(urgentHeadline(at(["a", 1]), two)).toEqual({
    urgent: 1,
    target: null,
    dismissed: at(["a", 1]),
  });
  expect(urgentHeadline(at(["a", 2]), at(["a", 1]))).toMatchObject({ target: "a" });
  // A disconnected machine keeps its level, so reconnecting does not raise the headline.
  expect(urgentHeadline(none, two)).toEqual({ urgent: 0, target: null, dismissed: two });
  // An acknowledgment on one machine does not hide a new urgent alert on another.
  expect(urgentHeadline(at(["a", 0], ["b", 2]), at(["a", 1], ["b", 1]))).toEqual({
    urgent: 2,
    target: "b",
    dismissed: at(["b", 1]),
  });
});

it("counts new answers to the user in a channel whose posts show only in the list", () => {
  const quiet = {
    ...alerts,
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
