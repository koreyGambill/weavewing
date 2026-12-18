import type { ChannelPost } from "@weave/contracts";
import { expect, it } from "vite-plus/test";
import { alertReadThrough, isChannelPostSnoozed } from "./channelPostState";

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

it("never advances the read cursor over an unloaded, snoozed or dismissed alert", () => {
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
  expect(alertReadThrough({ posts: [latest, dismissed, oldest], nextCursor: null }, 0, now)).toBe(
    1,
  );
});
