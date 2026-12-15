import type { Channel } from "@weave/contracts";
import { expect, it } from "vite-plus/test";
import { channelBellAttention, urgentAlertCount, urgentHeadline } from "./channelAttention";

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
    urgentAlertCount([
      alerts,
      { ...alerts, unacknowledgedAlerts: { urgent: 0, important: 4 } },
      { ...alerts, settings: { ...alerts.settings, raiseBell: false } },
      { ...alerts, settings: { ...alerts.settings, unreadDot: "muted" } },
      feed,
    ]),
  ).toBe(2);
});

it("keeps a dismissed headline hidden until urgent alerts outnumber the dismissal", () => {
  expect(urgentHeadline(0, null)).toEqual({ show: false, dismissed: null });
  expect(urgentHeadline(2, null)).toEqual({ show: true, dismissed: null });
  // Dismissing two hides the headline while both stay outstanding.
  expect(urgentHeadline(2, 2)).toEqual({ show: false, dismissed: 2 });
  // Acknowledging one lowers the dismissal so marking it unread brings the headline back.
  expect(urgentHeadline(1, 2)).toEqual({ show: false, dismissed: 1 });
  expect(urgentHeadline(2, 1)).toEqual({ show: true, dismissed: 1 });
  // A new urgent alert after the dismissal shows it again.
  expect(urgentHeadline(3, 2)).toEqual({ show: true, dismissed: 2 });
  // Once every urgent alert is handled the dismissal is forgotten.
  expect(urgentHeadline(0, 2)).toEqual({ show: false, dismissed: null });
});
