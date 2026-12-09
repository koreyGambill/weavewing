import type { Channel, ChannelPost } from "@weave/contracts";

export function feedAttention(channels: Iterable<Channel>) {
  let urgent = 0;
  let important = 0;
  let unread = 0;
  for (const channel of channels) {
    if (!channel.settings.raiseBell || channel.settings.unreadDot === "muted") continue;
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

export function feedWebUrl(value: string | undefined) {
  if (!value || !/^https?:\/\//i.test(value)) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch {
    return null;
  }
}

export function feedMarkdown(body: string) {
  return body.replace(
    /(\\*)(<|!(?=\[))/g,
    (_, escapes: string, token: string) => escapes + (escapes.length % 2 === 0 ? "\\" : "") + token,
  );
}

export type FeedFilter = "all" | "unacknowledged" | "flagged" | "snoozed" | "dismissed";

export function postMatchesFeedFilter(post: ChannelPost, filter: FeedFilter, now: number) {
  if (!post.alert) return true;
  if (post.alert.dismissedAt) return filter === "dismissed";
  if (post.alert.snoozedUntil && Date.parse(post.alert.snoozedUntil) > now) {
    return filter === "snoozed";
  }
  return filter !== "dismissed" && filter !== "snoozed";
}
