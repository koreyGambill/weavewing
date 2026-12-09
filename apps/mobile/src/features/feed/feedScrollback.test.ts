import type { ChannelPost } from "@weave/contracts";
import { expect, it } from "vite-plus/test";
import { feedNewDivider, mergeFeedPages, reconcileFeedHead } from "./feedScrollback";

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
