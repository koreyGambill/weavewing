import type { ChannelPost } from "@weave/contracts";

/** Checks whether the post's snooze ends after the given instant. */
export function isChannelPostSnoozed(post: ChannelPost, nowMs: number): boolean {
  const until = post.alert?.snoozedUntil;
  return until != null && Date.parse(until) > nowMs;
}
