import type { Channel } from "@weave/contracts";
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
