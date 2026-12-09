import type { ChannelPost, ChannelPostsPage } from "@weave/contracts";

interface FeedBridge {
  readonly before: number;
  readonly initialPage: ChannelPostsPage;
}

interface FeedHead {
  readonly received: ChannelPostsPage;
  readonly bridges: readonly FeedBridge[];
  readonly gap: boolean;
}

export function mergeFeedPages(pages: readonly ChannelPostsPage[]) {
  const posts = new Map<number, ChannelPost>();
  for (const page of pages) {
    for (const post of page.posts) if (!posts.has(post.id)) posts.set(post.id, post);
  }
  return [...posts.values()].sort((left, right) => right.id - left.id);
}

/** Beyond this many bridges a scrolled-up timeline stops following new posts, so refreshes stay bounded. */
const MAX_FEED_BRIDGES = 3;

export function reconcileFeedHead(
  current: FeedHead | null,
  received: ChannelPostsPage,
  pinned: boolean,
): FeedHead {
  if (!current || received.nextCursor === null || (pinned && current.bridges.length === 0)) {
    return { received, bridges: [], gap: false };
  }
  if (current.gap) return { ...current, received };
  const priorNewest = current.received.posts[0]?.id;
  const oldest = received.posts.at(-1)?.id;
  const gap = oldest !== undefined && priorNewest !== undefined && oldest > priorNewest;
  const dropped =
    oldest === undefined ? undefined : current.received.posts.find((post) => post.id < oldest);
  const bridgeStart = current.bridges[0]?.before ?? 0;
  const bridges =
    priorNewest !== undefined && (gap || (dropped && dropped.id >= bridgeStart))
      ? [{ before: priorNewest + 1, initialPage: current.received }, ...current.bridges]
      : current.bridges;
  return { received, bridges, gap: gap || bridges.length > MAX_FEED_BRIDGES };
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
