import type { Channel } from "@weave/contracts";

/** Counts channels eligible to raise the bell and keeps routine unread posts distinct from alerts. */
export function channelBellAttention(channels: Iterable<Channel>) {
  let alerts = 0;
  let pendingPosts = 0;
  let unreadPosts = 0;
  for (const channel of channels) {
    if (channel.kind === "alerts") {
      if (channel.settings.raiseBell && channel.settings.unreadDot !== "muted") {
        alerts += channel.unacknowledgedAlerts?.urgent ?? 0;
        alerts += channel.unacknowledgedAlerts?.important ?? 0;
      } else {
        alerts += channel.pendingOverrideCount ?? 0;
      }
      continue;
    }
    if (channel.settings.unreadDot === "muted") continue;
    if (channel.settings.unreadDot === "bell-and-list") unreadPosts += channel.unreadCount;
    // An answer to the user is news to them wherever the channel's posts show.
    unreadPosts += channel.unreadAnswers?.count ?? 0;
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
 * Picks the channel the urgent headline opens, or null to hide it. `dismissed` holds each channel's
 * urgent count at dismissal and falls with its acknowledgments, so a mark-unread or new alert in
 * any channel shows the headline again. Channels missing from `counts` keep their level.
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
