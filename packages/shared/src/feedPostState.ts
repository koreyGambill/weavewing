import type { Channel, ChannelPost, ChannelPostsPage, ChannelReply } from "@weave/contracts";

/** Checks whether the post's snooze ends after the given instant. */
export function isChannelPostSnoozed(post: ChannelPost, nowMs: number): boolean {
  const until = post.alert?.snoozedUntil;
  return until != null && Date.parse(until) > nowMs;
}

/** The newest read cursor that leaves snoozed, unseen or unloaded alerts untouched. */
export function alertReadThrough(
  page: ChannelPostsPage,
  readThrough: number,
  nowMs: number,
  seen: (post: ChannelPost) => boolean = () => true,
) {
  if (page.nextCursor !== null && (page.posts.at(-1)?.id ?? Infinity) > readThrough) return;
  let next: number | undefined;
  for (const post of [...page.posts].reverse()) {
    if (post.id <= readThrough) continue;
    // A dismissed one is dealt with, and no list shows it. If it calls the user again, it waits anew.
    if (isChannelPostSnoozed(post, nowMs) || !(post.alert?.dismissedAt || seen(post))) break;
    next = post.id;
  }
  return next;
}

/**
 * What of a channel's posts is read: all up to `position`, except `unread`, which the user marked as
 * unread, and also `seen` after it. `single` is false on a server that knows only the position.
 */
export type ChannelReadState = {
  position: number;
  seen: ReadonlySet<number>;
  /** Each with the number of its mark. */
  unread: ReadonlyMap<number, number>;
  single: boolean;
};

/** A server that cannot say where reading stopped counts what is unread at least. */
export function channelReadState(
  channel: Pick<Channel, "readThroughPostId" | "unreadCount" | "seenPosts" | "unreadPosts">,
): ChannelReadState {
  const { readThroughPostId, unreadCount, seenPosts, unreadPosts } = channel;
  return {
    position:
      readThroughPostId === undefined && unreadCount === 0 ? Infinity : (readThroughPostId ?? 0),
    seen: new Set(seenPosts),
    unread: new Map(unreadPosts?.map(({ postId, mark }) => [postId, mark])),
    single: seenPosts !== undefined,
  };
}

export const isPostRead = (id: number, { position, seen, unread }: ChannelReadState) =>
  !unread.has(id) && (id <= position || seen.has(id));

/** The last post before anything unread, so that a channel can open right after it. */
export const readUpTo = ({ position, unread }: ChannelReadState) =>
  Math.min(position, ...[...unread.keys()].map((id) => id - 1));

/** How many posts are unread. An older server counts what waits in Alerts instead. */
export const unreadPostCount = ({
  newPostCount,
  unreadCount,
}: Pick<Channel, "newPostCount" | "unreadCount">) => newPostCount ?? unreadCount;

/** The answers under a post that the user has not seen, from its `newAnswersFrom` on. */
export const newAnswers = (replies: readonly ChannelReply[] = [], from = Infinity) =>
  replies.filter(({ id, author }) => id >= from && author.kind !== "user");

/** How far new answers are read: to the last one seen before any that was not. */
export const answersReadThrough = (fresh: readonly number[], seen: ReadonlySet<number>) => {
  const unseen = fresh.findIndex((id) => !seen.has(id));
  return unseen === -1 ? fresh.at(-1) : fresh[unseen - 1];
};

export const newAnswersText = (count: number) => `${count} new answer${count === 1 ? "" : "s"}`;
