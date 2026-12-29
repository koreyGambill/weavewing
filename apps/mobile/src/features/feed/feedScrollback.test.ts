import type { ChannelPost } from "@weave/contracts";
import { expect, it } from "vite-plus/test";
import {
  feedMarkAllRead,
  feedNewDivider,
  feedReadThrough,
  feedStart,
  mergeFeedPages,
  reconcileFeedHead,
} from "./feedScrollback";

const page = (ids: readonly number[], nextCursor: number | null) => ({
  posts: ids.map((id) => ({ id }) as ChannelPost),
  nextCursor,
});

it("keeps a fixed query for the last visible head during a gap", () => {
  const first = page([8, 7, 6], 6);
  const burst = page([20, 19, 18], 18);
  const current = reconcileFeedHead(null, first, false);
  const pending = reconcileFeedHead(current, burst, false);
  expect(pending.gap).toBe(true);
  expect(pending.bridges).toEqual([{ before: 9, initialPage: first }]);
  expect(reconcileFeedHead(pending, page([21, 20, 19], 19), false).bridges).toBe(pending.bridges);
  expect(reconcileFeedHead(pending, page([21], null), false).bridges).toEqual([]);
});

it("stops following new posts once a scrolled-up timeline holds too many bridges", () => {
  let head = reconcileFeedHead(null, page([3, 2, 1], 1), false);
  for (let newest = 5; newest <= 13; newest += 2) {
    head = reconcileFeedHead(head, page([newest, newest - 1, newest - 2], newest - 2), false);
  }
  expect(head.gap).toBe(true);
  expect(head.bridges).toHaveLength(4);
});

it("bridges overlapping head pages without extending any page beyond its query result", () => {
  const first = page([8, 7, 6], 6);
  const current = reconcileFeedHead(null, first, false);
  const next = reconcileFeedHead(current, page([9, 8, 7], 7), false);
  const latest = reconcileFeedHead(next, page([10, 9, 8], 8), false);
  expect(latest.received.posts).toHaveLength(3);
  expect(latest.bridges).toEqual([{ before: 9, initialPage: first }]);
  const updatedBridge = page([8, 7, 5], null);
  const posts = mergeFeedPages([latest.received, updatedBridge]);
  expect(posts.map(({ id }) => id)).toEqual([10, 9, 8, 7, 5]);
  expect(feedNewDivider(posts, 5, null)).toBe(7);
});

it("starts a channel at its first unread post, or at its end when all is read", () => {
  const { posts } = page([9, 8, 7, 6], 6);
  const at = (over: Partial<Parameters<typeof feedStart>[0]>) =>
    feedStart({ posts, readThrough: 7, cursor: 6, olderPages: 0, failed: false, ...over });
  expect(at({})).toBe(8);
  expect(at({ readThrough: 9 })).toBe("end");
  expect(at({ posts: [] })).toBe("end");
  expect(at({ readThrough: null, cursor: null })).toBe(6);
  // An older server does not say what is read.
  expect(at({ readThrough: undefined })).toBe("end");
  expect(at({ readThrough: 2 })).toBe("older");
  // Too many to load them all, or no way to: as far back as it can.
  expect(at({ readThrough: 2, olderPages: 5 })).toBe(6);
  expect(at({ readThrough: 2, failed: true })).toBe(6);
});

it("reads a channel only as far as every unread post above was seen", () => {
  const { posts } = page([9, 8, 7, 6], 6);
  const read = (
    first: number,
    last: number,
    over: Partial<Parameters<typeof feedReadThrough>[0]> = {},
  ) =>
    feedReadThrough({
      kind: "feed",
      now: 0,
      shown: posts,
      posts,
      readThrough: 6,
      cursor: 6,
      seen: { first, last },
      ...over,
    });
  expect(read(7, 8)).toBe(8);
  expect(read(6, 9)).toBe(9);
  // Opened at the end: 7 and 8 stand above, unseen.
  expect(read(9, 9)).toBeNull();
  expect(read(6, 6)).toBeNull();
  // An unread post may stand above what is loaded.
  expect(read(6, 9, { readThrough: 3 })).toBeNull();
  expect(read(8, 9, { readThrough: undefined })).toBe(9);
  expect(read(6, 8, { readThrough: undefined })).toBeNull();
  // Alerts are read up to a snoozed one, which is new again when it wakes.
  const alerts = posts.map((post) => ({
    ...post,
    alert: {
      importance: "urgent" as const,
      threadId: null,
      dismissedAt: null,
      repeatCount: 0,
      snoozedUntil: post.id === 8 ? "2026-12-02T00:00:00Z" : null,
    },
  }));
  const shown = alerts.filter(({ id }) => id !== 8);
  expect(read(7, 9, { kind: "alerts", posts: alerts, shown })).toBe(7);
  expect(read(9, 9, { kind: "alerts", posts: alerts, shown, readThrough: 7 })).toBeNull();
  expect(
    read(7, 9, { kind: "alerts", posts: alerts, shown: alerts, now: Date.parse("2027-01-01") }),
  ).toBe(9);
});

it("marks a channel read to its newest post while some unread ones are off screen", () => {
  const { posts } = page([9, 8, 7, 6], 6);
  const until = (over: Partial<Parameters<typeof feedMarkAllRead>[0]> = {}) =>
    feedMarkAllRead({
      kind: "feed",
      newest: 9,
      shown: posts,
      posts,
      readThrough: 6,
      cursor: 6,
      onScreen: [6, 7],
      now: 0,
      ...over,
    });
  expect(until()).toBe(9);
  expect(until({ onScreen: [7, 8, 9] })).toBeNull();
  expect(until({ readThrough: 9 })).toBeNull();
  // Unread posts stand above what is loaded, or newer ones came that the list does not show yet.
  expect(until({ onScreen: [6, 7, 8, 9], readThrough: 2 })).toBe(9);
  expect(until({ onScreen: [6, 7, 8, 9], newest: 12 })).toBe(12);
  // Not known: what is on screen, or on an older server what is read.
  expect(until({ onScreen: null })).toBeNull();
  expect(until({ readThrough: undefined })).toBeNull();
  // A snoozed alert is not read before the user has seen it again.
  const alert = {
    importance: "urgent" as const,
    threadId: null,
    dismissedAt: null,
    repeatCount: 0,
    snoozedUntil: null,
  };
  const alerts = posts.map((post) => ({
    ...post,
    alert: { ...alert, snoozedUntil: post.id === 9 ? "2026-12-02T00:00:00Z" : null },
  }));
  expect(until({ kind: "alerts", posts: alerts, shown: alerts.slice(1) })).toBe(8);
  expect(
    until({ kind: "alerts", posts: alerts, shown: alerts.slice(1), readThrough: 2 }),
  ).toBeNull();
  // One that was dismissed is dealt with.
  const dismissed = posts.map((post) => ({
    ...post,
    alert: { ...alert, dismissedAt: post.id === 7 ? "2026-12-01T00:00:00Z" : null },
  }));
  const active = dismissed.filter(({ id }) => id !== 7);
  expect(until({ kind: "alerts", posts: dismissed, shown: active, onScreen: [6] })).toBe(9);
  // While older ones load, nobody knows what stands above.
  expect(until({ kind: "alerts", posts: alerts, readThrough: 2, cursor: undefined })).toBeNull();
});
