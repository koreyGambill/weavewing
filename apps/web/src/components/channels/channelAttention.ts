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

/**
 * Counts the urgent alerts the bell raises in each eligible Alerts channel, keyed by channel.
 * Important alerts, Feed posts, muted channels and channels that do not raise the bell never count.
 */
export function urgentAlertCounts(entries: Iterable<{ key: string; channel: Channel }>) {
  const counts = new Map<string, number>();
  for (const { key, channel } of entries) {
    if (channel.kind !== "alerts" || !channel.settings.raiseBell) continue;
    if (channel.settings.unreadDot === "muted") continue;
    counts.set(key, channel.unacknowledgedAlerts?.urgent ?? 0);
  }
  return counts;
}

/**
 * Decides whether the urgent headline shows and which channel it opens. `dismissed` holds, per
 * channel, how many urgent alerts were outstanding when the user dismissed it. Each level falls
 * with that channel's acknowledgments, so marking one unread or a new urgent alert on any machine
 * raises the headline again even when another machine's acknowledgment keeps the total unchanged.
 * A channel missing from `counts`, such as a disconnected machine, keeps its level.
 */
export function urgentHeadline(
  counts: ReadonlyMap<string, number>,
  dismissed: ReadonlyMap<string, number>,
) {
  let urgent = 0;
  let target: string | null = null;
  let lowered: Map<string, number> | null = null;
  for (const [key, count] of counts) {
    urgent += count;
    const level = dismissed.get(key) ?? 0;
    if (count < level) {
      lowered ??= new Map(dismissed);
      if (count === 0) lowered.delete(key);
      else lowered.set(key, count);
    }
    if (target === null && count > level) target = key;
  }
  return { urgent, target, dismissed: lowered ?? dismissed };
}
