import type { Channel } from "@weave/contracts";
import { unreadPostCount } from "@weave/shared/feedPostState";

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
    if (channel.settings.unreadDot === "bell-and-list") unreadPosts += unreadPostCount(channel);
    // An answer to the user is news to them wherever the channel's posts show.
    unreadPosts += channel.unreadAnswers?.count ?? 0;
    if (channel.settings.raiseBell && channel.settings.mustAcknowledge) {
      pendingPosts += channel.unacknowledgedAttentionCount ?? channel.unacknowledgedCount;
    }
  }
  return { alerts, pendingPosts, unreadPosts };
}
