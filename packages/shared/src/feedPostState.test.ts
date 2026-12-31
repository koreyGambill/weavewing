import type { ChannelPost } from "@weave/contracts";
import { expect, it } from "vite-plus/test";
import {
  answersReadThrough,
  alertReadThrough,
  channelReadState,
  isChannelPostSnoozed,
  isPostRead,
  readUpTo,
  unreadPostCount,
} from "./feedPostState.ts";

it("compares snoozes by instant across offsets and expires them on the boundary", () => {
  const post: ChannelPost = {
    id: 1,
    channelId: "00000000-0000-4000-8000-000000000001" as ChannelPost["channelId"],
    createdAt: "2026-01-01T15:00:00.000Z",
    title: "Build failed",
    body: "",
    author: { kind: "system", id: "build" },
    outcome: "none",
    flagged: false,
    acknowledgedAt: null,
    acknowledgedBy: null,
    alert: {
      importance: "urgent",
      dismissedAt: null,
      threadId: null,
      repeatCount: 0,
      snoozedUntil: "2026-01-01T11:00:00-07:00",
    },
  };
  expect(isChannelPostSnoozed(post, Date.parse("2026-01-01T15:10:00Z"))).toBe(true);
  expect(isChannelPostSnoozed(post, Date.parse("2026-01-01T18:00:00Z"))).toBe(false);
});

it("never advances the read cursor over an unloaded or snoozed alert, but over a dismissed one", () => {
  const oldest = { id: 1 } as ChannelPost;
  const hidden = {
    ...oldest,
    id: 2,
    alert: { snoozedUntil: "2026-01-01T18:00:00Z", dismissedAt: null },
  } as ChannelPost;
  const latest = { ...oldest, id: 3 };
  const now = Date.parse("2026-01-01T15:10:00Z");

  expect(alertReadThrough({ posts: [latest, hidden], nextCursor: 2 }, 0, now)).toBeUndefined();
  expect(alertReadThrough({ posts: [latest, hidden, oldest], nextCursor: null }, 0, now)).toBe(1);
  expect(
    alertReadThrough({ posts: [latest, hidden, oldest], nextCursor: null }, 1, now),
  ).toBeUndefined();
  expect(
    alertReadThrough(
      { posts: [latest, hidden, oldest], nextCursor: null },
      1,
      Date.parse(hidden.alert!.snoozedUntil!),
    ),
  ).toBe(3);
  expect(
    alertReadThrough(
      { posts: [latest, oldest], nextCursor: null },
      0,
      now,
      (post) => post === latest,
    ),
  ).toBeUndefined();
  const dismissed = {
    ...hidden,
    alert: { ...hidden.alert!, snoozedUntil: null, dismissedAt: "2026-01-01T15:00:00Z" },
  };
  const page = { posts: [latest, dismissed, oldest], nextCursor: null };
  expect(alertReadThrough(page, 0, now)).toBe(3);
  // No list shows it, so it is never seen.
  expect(alertReadThrough(page, 0, now, (post) => post !== dismissed)).toBe(3);
  expect(alertReadThrough(page, 0, now, (post) => post === oldest)).toBe(2);
});

it("reads answers only up to the first one that was not seen", () => {
  expect(answersReadThrough([3, 5, 7], new Set([3, 5, 7]))).toBe(7);
  expect(answersReadThrough([3, 5, 7], new Set([3, 7]))).toBe(3);
  expect(answersReadThrough([3, 5, 7], new Set([5, 7]))).toBeUndefined();
  expect(answersReadThrough([], new Set([3]))).toBeUndefined();
});

it("knows single posts as read or unread on both sides of the position", () => {
  const channel = {
    readThroughPostId: 10,
    unreadCount: 3,
    seenPosts: [12] as never,
    unreadPosts: [
      { postId: 4, mark: -8 },
      { postId: 14, mark: -9 },
    ] as never,
  };
  const state = channelReadState(channel);
  expect([3, 4, 10, 11, 12, 14].map((id) => isPostRead(id, state))).toEqual([
    true,
    false,
    true,
    false,
    true,
    false,
  ]);
  expect(readUpTo(state)).toBe(3);
  expect(state.unread.get(4)).toBe(-8);
  expect(unreadPostCount({ ...channel, newPostCount: 4 })).toBe(4);
  expect(unreadPostCount(channel)).toBe(3);
});

it("goes by the position alone on a server that knows nothing else", () => {
  const state = channelReadState({ readThroughPostId: 10, unreadCount: 3 });
  expect(state.single).toBe(false);
  expect([10, 11].map((id) => isPostRead(id, state))).toEqual([true, false]);
  expect(readUpTo(state)).toBe(10);
  expect(isPostRead(500, channelReadState({ unreadCount: 0 }))).toBe(true);
});
