import type { Channel, ChannelPost } from "@weave/contracts";
import { expect, it } from "vite-plus/test";

import {
  channelNotificationLabel,
  createChannelAnswerObserver,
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

it("presents each new answer to the user once, only where every post notifies", () => {
  const reply = (id: number, kind: "agent" | "user" = "agent") => ({
    id,
    author: { kind, id: "someone" },
    body: `Answer ${id}`,
    createdAt: "2026-01-01T00:00:00.000Z",
  });
  const asked = post(1, { replies: [reply(5)], newAnswersFrom: 5 });
  const answered = post(1, {
    replies: [reply(5), reply(6, "user"), reply(7)],
    newAnswersFrom: 5,
  });
  const others = post(2, { replies: [reply(8)] });
  const observe = createChannelAnswerObserver();
  // What waited before the app started is no news.
  expect(observe(channel, [asked])).toEqual([]);
  expect(observe(channel, [others, answered])).toEqual([{ post: answered, answer: reply(7) }]);
  expect(observe(channel, [others, answered])).toEqual([]);
  const mine = createChannelAnswerObserver();
  const forMe = {
    ...channel,
    settings: { ...channel.settings, notify: "failures-and-warnings" as const },
  };
  mine(forMe, []);
  expect(mine(forMe, [answered])).not.toEqual([]);
  for (const settings of [{ notify: "never" as const }, { unreadDot: "muted" as const }]) {
    const quiet = createChannelAnswerObserver();
    const quietChannel = { ...channel, settings: { ...channel.settings, ...settings } };
    quiet(quietChannel, []);
    expect(quiet(quietChannel, [answered])).toEqual([]);
  }
});

it("stays silent about an old answer whose post moves up when another is deleted", () => {
  const asked = (id: number, answerId: number) =>
    post(id, {
      replies: [
        {
          id: answerId,
          author: { kind: "agent", id: "someone" },
          body: "187.70",
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      ],
      newAnswersFrom: answerId,
    });
  const observe = createChannelAnswerObserver();
  const watched = Array.from({ length: 10 }, (_, index) => post(20 - index));
  expect(observe(channel, watched)).toEqual([]);
  // Post 20 is deleted, so post 10 becomes the tenth newest with an answer from long ago.
  const old = asked(10, 5);
  const left = watched.slice(1);
  expect(observe(channel, [...left, old])).toEqual([]);
  // From now on it is watched, and so is a post that is newer than all of them.
  const again = asked(10, 6);
  expect(observe(channel, [...left, again]).map(({ answer }) => answer.id)).toEqual([6]);
  expect(observe(channel, [asked(21, 7), ...left]).map(({ answer }) => answer.id)).toEqual([7]);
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
  ["answer", "info", "New answer"],
] as const)("labels a %s toast of %s severity %s", (source, severity, label) => {
  expect(channelNotificationLabel(source, severity)).toBe(label);
});
