import type { ChannelPost, ChannelPostsPage } from "@weave/contracts";

interface FeedHead {
  readonly received: ChannelPostsPage;
  readonly visible: ChannelPostsPage;
  readonly gap: boolean;
}

export function mergeFeedPages(pages: readonly ChannelPostsPage[]) {
  const posts = new Map<number, ChannelPost>();
  for (const page of pages) {
    for (const post of page.posts) if (!posts.has(post.id)) posts.set(post.id, post);
  }
  return [...posts.values()].sort((left, right) => right.id - left.id);
}

export function reconcileFeedHead(
  current: FeedHead | null,
  received: ChannelPostsPage,
  pinned: boolean,
): FeedHead {
  if (!current) return { received, visible: received, gap: false };
  const oldest = received.posts.at(-1)?.id;
  const priorNewest = current.visible.posts[0]?.id;
  const priorCursor = current.visible.nextCursor;
  const gap = oldest !== undefined && priorNewest !== undefined && oldest > priorNewest;
  if (gap && !pinned) return { received, visible: current.visible, gap: true };
  if (pinned || oldest === undefined || received.nextCursor === null)
    return { received, visible: received, gap: false };
  const retained = current.visible.posts.filter((post) => post.id < oldest);
  if (!retained.length) return { received, visible: received, gap: false };
  return {
    received,
    gap: false,
    visible: { posts: [...received.posts, ...retained], nextCursor: priorCursor },
  };
}

export function feedNewDivider(
  posts: readonly ChannelPost[],
  readThrough: number | null | undefined,
  cursor: number | null | undefined,
) {
  if (
    readThrough === undefined ||
    (cursor !== null && !posts.some((post) => post.id <= (readThrough ?? 0)))
  )
    return undefined;
  return posts.findLast((post) => post.id > (readThrough ?? 0))?.id;
}
