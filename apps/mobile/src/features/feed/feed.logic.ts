import type { Channel, ChannelPost } from "@weave/contracts";

export function feedAttention(channels: Iterable<Channel>) {
  let urgent = 0;
  let important = 0;
  let unread = 0;
  for (const channel of channels) {
    if (!channel.settings.raiseBell || channel.settings.unreadDot === "muted") {
      if (channel.kind === "alerts") important += channel.pendingOverrideCount ?? 0;
      continue;
    }
    const attention = channel.unacknowledgedAttentionCount ?? channel.unacknowledgedCount;
    if (channel.kind === "alerts") {
      urgent += channel.unacknowledgedAlerts?.urgent ?? 0;
      important += channel.unacknowledgedAlerts?.important ?? attention;
    } else if (channel.settings.mustAcknowledge) {
      important += attention;
    } else {
      unread += channel.unreadCount;
    }
  }
  return { urgent, important, unread };
}

export function isMissingChannelSubscription(error: string) {
  return error.includes("Unknown request tag: channels.subscribe");
}

export type FeedFilter = "all" | "unacknowledged" | "flagged" | "snoozed" | "dismissed";

/**
 * The filters a channel offers. Without required acknowledgment every post counts as
 * unacknowledged, so that filter is offered only while selected.
 */
export function feedFilterOptions(
  channel: Pick<Channel, "kind" | "settings">,
  selected: FeedFilter,
): ReadonlyArray<{ readonly value: FeedFilter; readonly label: string }> {
  return [
    { value: "all", label: "All" },
    ...(channel.settings.mustAcknowledge || selected === "unacknowledged"
      ? [{ value: "unacknowledged" as const, label: "Unacknowledged" }]
      : []),
    { value: "flagged", label: "Flagged" },
    ...(channel.kind === "alerts"
      ? [
          { value: "snoozed" as const, label: "Snoozed" },
          { value: "dismissed" as const, label: "Dismissed" },
        ]
      : []),
  ];
}

export function postMatchesFeedFilter(post: ChannelPost, filter: FeedFilter, now: number) {
  if (!post.alert) return true;
  if (post.alert.dismissedAt) return filter === "dismissed";
  if (post.alert.snoozedUntil && Date.parse(post.alert.snoozedUntil) > now) {
    return filter === "snoozed";
  }
  return filter !== "dismissed" && filter !== "snoozed";
}

/** The earliest snooze among `posts` that ends after `now`, in epoch ms. */
export function nextSnoozeWake(posts: readonly ChannelPost[], now: number) {
  let next: number | null = null;
  for (const post of posts) {
    const until = post.alert?.snoozedUntil ? Date.parse(post.alert.snoozedUntil) : Number.NaN;
    if (until > now && (next === null || until < next)) next = until;
  }
  return next;
}
