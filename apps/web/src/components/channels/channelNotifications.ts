import type { Channel, ChannelPost, NotificationSeverity } from "@weave/contracts";

/** Emits new feed reports after the first page primes the observer. */
export function createChannelNotificationObserver() {
  let newest: number | null = null;
  return (channel: Channel, posts: readonly ChannelPost[]) => {
    if (channel.kind !== "feed") return [];
    const previous = newest;
    newest = Math.max(newest ?? 0, ...posts.map((post) => post.id));
    if (previous === null || channel.settings.unreadDot === "muted") return [];
    return posts.filter(
      (post) =>
        post.id > previous &&
        !post.notificationSuppressed &&
        (channel.settings.notify === "every-post" ||
          (channel.settings.notify === "failures-and-warnings" &&
            (post.outcome === "warn" || post.outcome === "fail"))),
    );
  };
}

/** Names a toast the way the Feed names its post: P0 and P1 for alerts, the outcome for reports. */
export function channelNotificationLabel(
  source: "alert" | "post",
  severity: NotificationSeverity,
): string {
  if (source === "alert")
    return severity === "critical" ? "P0" : severity === "warning" ? "P1" : "Alert";
  return severity === "critical" ? "Failed" : severity === "warning" ? "Warning" : "Channel post";
}
