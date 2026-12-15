import type { Channel } from "@weave/contracts";

/** Counts channels eligible to raise the bell and keeps routine unread posts distinct from alerts. */
export function channelBellAttention(channels: Iterable<Channel>) {
  let alerts = 0;
  let pendingPosts = 0;
  let unreadPosts = 0;
  for (const channel of channels) {
    if (channel.settings.unreadDot === "muted") continue;
    if (channel.kind === "alerts") {
      if (channel.settings.raiseBell) {
        alerts += channel.unacknowledgedAlerts?.urgent ?? 0;
        alerts += channel.unacknowledgedAlerts?.important ?? 0;
      }
      continue;
    }
    if (channel.settings.unreadDot === "bell-and-list") unreadPosts += channel.unreadCount;
    if (channel.settings.raiseBell && channel.settings.mustAcknowledge) {
      pendingPosts += channel.unacknowledgedAttentionCount ?? channel.unacknowledgedCount;
    }
  }
  return { alerts, pendingPosts, unreadPosts };
}

/** Counts the urgent alerts the bell raises; important alerts and Feed posts never reach the headline. */
export function urgentAlertCount(channels: Iterable<Channel>) {
  let urgent = 0;
  for (const channel of channels) {
    if (channel.kind !== "alerts" || !channel.settings.raiseBell) continue;
    if (channel.settings.unreadDot === "muted") continue;
    urgent += channel.unacknowledgedAlerts?.urgent ?? 0;
  }
  return urgent;
}

/**
 * Decides whether the urgent headline shows. `dismissed` is how many urgent alerts were outstanding
 * when the user dismissed it; it falls with acknowledgments so marking one unread raises it again,
 * while unrelated channel updates leave a dismissed headline hidden.
 */
export function urgentHeadline(urgent: number, dismissed: number | null) {
  const level = dismissed === null || urgent === 0 ? null : Math.min(dismissed, urgent);
  return { show: urgent > (level ?? 0), dismissed: level };
}
