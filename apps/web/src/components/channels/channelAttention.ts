import type { Channel } from "@weave/contracts";

/** Counts channels eligible to raise the bell and keeps routine unread posts distinct from alerts. */
export function channelBellAttention(channels: Iterable<Channel>) {
  let critical = 0;
  let warning = 0;
  let unreadPosts = 0;
  for (const channel of channels) {
    if (!channel.settings.raiseBell || channel.settings.unreadDot === "muted") continue;
    if (channel.kind === "alerts") {
      critical += channel.unacknowledgedAlerts?.urgent ?? 0;
      warning += channel.unacknowledgedAlerts?.important ?? 0;
    } else if (channel.settings.mustAcknowledge) {
      warning += channel.unacknowledgedAttentionCount ?? channel.unacknowledgedCount;
    } else {
      unreadPosts += channel.unreadCount;
    }
  }
  return { critical, warning, unreadPosts };
}
