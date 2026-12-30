import type { ChannelPost, ChannelPostsPage } from "@weave/contracts";
import { expect, it } from "vite-plus/test";

import {
  addPage,
  mergeChannelPosts,
  pageCursor,
  reconcile,
  scrollbackPosts,
  startPosts,
  unbrokenPages,
  type Scrollback,
} from "./channelScrollback";

const post = (id: number) => ({ id }) as ChannelPost;
const page = (ids: readonly number[], nextCursor: number | null): ChannelPostsPage => ({
  posts: ids.map(post),
  nextCursor: nextCursor as ChannelPostsPage["nextCursor"],
});
const start = (head: ChannelPostsPage, revision: number): Scrollback => ({
  received: head,
  head,
  headRevision: revision,
  history: [],
  start: null,
  gap: false,
});

it("stamps a bridge page with the revision its posts were read at", () => {
  const scrolled = start(page([20, 19, 18], 17), 1);
  const next = reconcile(scrolled, page([22, 21, 20, 19], 18), false, 2);
  expect(next.history).toEqual([{ before: 21, page: scrolled.head, revision: 1 }]);
  expect(next.headRevision).toBe(2);
});

it("leaves out history copies of posts the live head no longer has", () => {
  const scrollback: Scrollback = {
    ...start(page([30, 28], 27), 3),
    history: [
      { before: 31, page: page([30, 29, 28], 27), revision: 2 },
      { before: 27, page: page([26, 25], null), revision: 2 },
    ],
  };
  expect(scrollbackPosts(scrollback).map(({ id }) => id)).toEqual([30, 28, 26, 25]);
});

it("orders Alerts across machines by time without discarding posts with the same ID", () => {
  const studio = { ...post(7), createdAt: "2026-12-18T10:00:00Z" };
  const laptop = { ...post(7), createdAt: "2026-12-18T09:00:00Z" };
  const olderStudio = { ...post(6), createdAt: "2026-12-18T08:00:00Z" };
  const visible = mergeChannelPosts([
    { key: "studio:alerts", posts: [studio, olderStudio] },
    { key: "laptop:alerts", posts: [laptop] },
  ]);
  expect(visible.map(({ sourceKey, post }) => [sourceKey, post.id])).toEqual([
    ["studio:alerts", 7],
    ["laptop:alerts", 7],
    ["studio:alerts", 6],
  ]);
  expect(new Set(visible.map(({ key }) => key)).size).toBe(3);
});

const range = (from: number, to: number) =>
  Array.from({ length: from - to + 1 }, (_, index) => from - index);
const ids = (posts: readonly ChannelPost[]) => posts.map(({ id }) => id);
const always = () => true;

it("keeps the posts around the start apart until nothing is missing before the newest", () => {
  // Reading stopped at 10. The newest page holds 91 to 100.
  let scrollback = start(page(range(100, 91), 91), 1);
  const add = (place: Parameters<typeof addPage>[1], before: number, to: number) => {
    const loaded = page(range(before - 1, to), to > 1 ? to : null);
    scrollback = addPage(scrollback, place, { before, page: loaded, revision: 1 });
  };
  add("start", 31, 5);
  expect(ids(startPosts(scrollback))).toEqual(range(30, 5));
  expect(ids(scrollbackPosts(scrollback))).toEqual([...range(100, 91), ...range(30, 5)]);
  // Each part can be read on its own, and neither reaches across.
  expect(unbrokenPages(scrollback, always).map(({ posts }) => ids(posts))).toEqual([
    range(100, 91),
    range(30, 5),
  ]);
  add("newer", 61, 31);
  add("older", 91, 71);
  expect(scrollback.start).not.toBeNull();
  add("older-start", 5, 1);
  add("newer", 91, 61);
  expect(scrollback.start).toBeNull();
  expect(pageCursor(scrollback)).toBeNull();
  expect(ids(scrollbackPosts(scrollback))).toEqual(range(100, 1));
  expect(unbrokenPages(scrollback, always).map(({ posts }) => ids(posts))).toEqual([range(100, 1)]);
});

it("joins both parts when the older posts reach the start, and drops a page that came too late", () => {
  let scrollback = addPage(start(page(range(50, 41), 41), 1), "start", {
    before: 21,
    page: page(range(20, 11), 11),
    revision: 1,
  });
  const late = { before: 30, page: page(range(29, 25), 25), revision: 1 };
  expect(addPage(scrollback, "older", late)).toBe(scrollback);
  scrollback = addPage(scrollback, "older", {
    before: 41,
    page: page(range(40, 21), 21),
    revision: 1,
  });
  expect(scrollback.start).toBeNull();
  expect(pageCursor(scrollback)).toBe(11);
  expect(ids(scrollbackPosts(scrollback))).toEqual(range(50, 11));
});
