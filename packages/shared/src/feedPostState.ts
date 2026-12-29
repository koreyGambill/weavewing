import type { ChannelPost, ChannelPostsPage } from "@weave/contracts";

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
    // A dismissed one is dealt with, and no list shows it. If it repeats, it waits for the user anew.
    if (isChannelPostSnoozed(post, nowMs) || !(post.alert?.dismissedAt || seen(post))) break;
    next = post.id;
  }
  return next;
}
