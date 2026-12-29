import type { Channel, ChannelPost, ChannelPostsPage } from "@weave/contracts";
import { alertReadThrough } from "@weave/shared/feedPostState";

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

/** Pages of older posts that a channel loads by itself to find the first unread one. */
const MAX_START_PAGES = 5;

/**
 * Where a channel opens: at a post's id, at its end, or not before older posts are there. It opens
 * at the first unread post, or at the oldest loaded one when the unread ones reach too far back.
 */
export function feedStart(input: {
  /** Newest first. */
  readonly posts: readonly ChannelPost[];
  readonly readThrough: number | null | undefined;
  readonly cursor: number | null | undefined;
  readonly olderPages: number;
  readonly failed: boolean;
}): number | "end" | "older" {
  const { posts, readThrough, cursor } = input;
  const newest = posts[0]?.id;
  if (newest === undefined || readThrough === undefined || newest <= (readThrough ?? 0))
    return "end";
  const divider = feedNewDivider(posts, readThrough, cursor);
  if (divider !== undefined) return divider;
  return input.failed || input.olderPages >= MAX_START_PAGES ? posts.at(-1)!.id : "older";
}

/** The posts between the highest and the lowest one that were on screen since the list started. */
export interface SeenPosts {
  readonly first: number;
  readonly last: number;
}

/** Alerts end before one that is snoozed or not loaded, so that it is still new when it wakes. */
const alertsRead = (
  input: {
    readonly posts: readonly ChannelPost[];
    readonly readThrough: number | null;
    readonly cursor: number | null | undefined;
    readonly now: number;
  },
  last = Infinity,
) =>
  alertReadThrough(
    // Without a cursor yet, older ones are on their way.
    { posts: [...input.posts], nextCursor: input.cursor === undefined ? 0 : input.cursor },
    input.readThrough ?? 0,
    input.now,
    ({ id }) => id <= last,
  );

/**
 * How far a channel is read: to the lowest post seen, if every unread one above it was seen too.
 * A list moves without gaps, so what lies between two posts it showed was on screen as well.
 */
export function feedReadThrough(input: {
  readonly kind: Channel["kind"];
  /** Those the list shows, newest first. */
  readonly shown: readonly ChannelPost[];
  readonly posts: readonly ChannelPost[];
  readonly readThrough: number | null | undefined;
  readonly cursor: number | null | undefined;
  readonly seen: SeenPosts | null;
  readonly now: number;
}): number | null {
  const { shown, readThrough, seen } = input;
  if (seen === null || seen.last <= (readThrough ?? 0)) return null;
  // An older server does not say what is read, only that its end was reached.
  if (readThrough === undefined) return seen.last === shown[0]?.id ? seen.last : null;
  const divider = feedNewDivider(input.posts, readThrough, input.cursor);
  const first =
    divider === undefined ? undefined : shown.findLast((post) => post.id >= divider)?.id;
  if (first === undefined || seen.first > first) return null;
  return input.kind === "alerts"
    ? (alertsRead({ ...input, readThrough }, seen.last) ?? null)
    : seen.last;
}

/**
 * Up to where "Mark all read" reads a channel: its newest loaded post, or for alerts the last one
 * before any that is snoozed or not loaded. Null while every unread post is on screen.
 */
export function feedMarkAllRead(input: {
  readonly kind: Channel["kind"];
  readonly newest: number | undefined;
  /** Those the list shows, newest first. */
  readonly shown: readonly ChannelPost[];
  readonly posts: readonly ChannelPost[];
  readonly readThrough: number | null | undefined;
  readonly cursor: number | null | undefined;
  readonly onScreen: readonly number[] | null;
  readonly now: number;
}): number | null {
  const { posts, readThrough, cursor, onScreen } = input;
  // An older server does not say what is read.
  if (readThrough === undefined || onScreen === null) return null;
  const read = readThrough ?? 0;
  const last = input.kind === "alerts" ? alertsRead({ ...input, readThrough }) : input.newest;
  if (last === undefined || last <= read) return null;
  const allLoaded =
    feedNewDivider(posts, readThrough, cursor) !== undefined && posts[0]!.id >= last;
  const allOnScreen = input.shown.every(
    ({ id }) => id <= read || id > last || onScreen.includes(id),
  );
  return allLoaded && allOnScreen ? null : last;
}
