import type { ChannelPost } from "@weave/contracts";
import { expect, it } from "vite-plus/test";
import { feedNewDivider, mergeFeedPages, reconcileFeedHead } from "./feedScrollback";

const page = (ids: readonly number[], nextCursor: number | null) => ({
  posts: ids.map((id) => ({ id }) as ChannelPost),
  nextCursor,
});

it("keeps the visible window through a burst until returning to latest", () => {
  const first = page([8, 7, 6], 6);
  const history = page([5, 4], 4);
  const burst = page([20, 19, 18], 18);
  const current = reconcileFeedHead(null, first, false);
  const pending = reconcileFeedHead(current, burst, false);
  expect(pending.visible).toBe(first);
  expect(pending.received).toBe(burst);
  expect(mergeFeedPages([pending.visible, history]).map(({ id }) => id)).toEqual([8, 7, 6, 5, 4]);
  expect(reconcileFeedHead(pending, burst, true).visible).toBe(burst);
});

it("keeps the fixed older cursor and bridges overlapping live pages without duplicate posts", () => {
  const first = page([8, 7, 6], 6);
  const current = reconcileFeedHead(null, first, false);
  const next = reconcileFeedHead(current, page([9, 8, 7], 7), false);
  const older = page([6, 5, 4], null);
  expect(next.visible.nextCursor).toBe(6);
  const posts = mergeFeedPages([next.visible, older]);
  expect(posts.map(({ id }) => id)).toEqual([9, 8, 7, 6, 5, 4]);
  expect(feedNewDivider(posts, 5, null)).toBe(6);
  expect(feedNewDivider(next.visible.posts, 5, 6)).toBeUndefined();
});
