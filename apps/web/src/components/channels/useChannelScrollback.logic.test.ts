import type { ChannelPost, ChannelPostsPage } from "@weave/contracts";
import { expect, it } from "vite-plus/test";

import { reconcile, scrollbackPosts, type Scrollback } from "./useChannelScrollback";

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
