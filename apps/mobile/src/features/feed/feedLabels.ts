import type { Channel, ChannelPost } from "@weave/contracts";
import { cleanSenderName, recordedSenderName } from "@weave/shared/feedSender";
import type { feedAttention } from "./feed.logic";

export function feedChannelCount(channel: Channel) {
  if (channel.kind === "alerts" || channel.settings.mustAcknowledge) {
    return channel.unacknowledgedCount > 0 ? `${channel.unacknowledgedCount} to acknowledge` : null;
  }
  return channel.settings.unreadDot !== "muted" && channel.unreadCount > 0
    ? `${channel.unreadCount} unread`
    : null;
}

export function feedBellLabel(
  { urgent, important, unread }: ReturnType<typeof feedAttention>,
  legacyUnread: number,
  failed: boolean,
) {
  const parts = ["Feed"];
  if (urgent) parts.push(`${urgent} urgent to acknowledge`);
  if (important) parts.push(`${important} important to acknowledge`);
  const totalUnread = unread + legacyUnread;
  if (totalUnread) parts.push(`${totalUnread} unread`);
  // A failing stream's zero proves nothing, so the label says so.
  if (parts.length === 1 && failed) parts.push("could not load");
  return parts.join(", ");
}

/** Who a post is from. What came from outside says so first, so no name can hide or imitate it. */
export function feedPostSender(post: Pick<ChannelPost, "author" | "postedThrough" | "origin">) {
  if (post.postedThrough !== undefined)
    return `Outside · ${cleanSenderName(post.postedThrough.name)} · feed grant`;
  const name = recordedSenderName(post);
  return post.origin === "outside" ? `Outside · ${name}` : name;
}

/** How often the sender posted a folded report and when it last did, or null for a single post. */
export function feedPostRepeatLabel(post: Pick<ChannelPost, "createdAt" | "repeat">) {
  if (post.repeat === undefined) return null;
  const last = new Date(post.repeat.lastSeenAt);
  const time = last.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const sameDay = last.toDateString() === new Date(post.createdAt).toDateString();
  return `Posted ${post.repeat.occurrences} times, last ${sameDay ? time : `${last.toLocaleDateString()} ${time}`}`;
}
