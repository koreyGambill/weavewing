import type { Channel } from "@weave/contracts";

/** Counts channels eligible to raise the bell and keeps routine unread posts distinct from alerts. */
export function channelBellAttention(channels: Iterable<Channel>) {
  let critical = 0;
  let warning = 0;
  let unreadPosts = 0;
  for (const channel of channels) {
    if (channel.settings.unreadDot === "muted") continue;
    if (channel.kind === "alerts") {
      if (channel.settings.raiseBell) {
        critical += channel.unacknowledgedAlerts?.urgent ?? 0;
        warning += channel.unacknowledgedAlerts?.important ?? 0;
      }
      continue;
    }
    if (channel.settings.unreadDot === "bell-and-list") unreadPosts += channel.unreadCount;
    if (channel.settings.raiseBell && channel.settings.mustAcknowledge) {
      warning += channel.unacknowledgedAttentionCount ?? channel.unacknowledgedCount;
    }
  }
  return { critical, warning, unreadPosts };
}
