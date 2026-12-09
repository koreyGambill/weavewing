import type { Channel, ChannelPost } from "@weave/contracts";

/** Emits new eligible posts after the first page primes the observer. */
export function createChannelNotificationObserver() {
  let newest: number | null = null;
  let repeats = new Map<number, number>();
  return (channel: Channel, posts: readonly ChannelPost[]) => {
    const previous = newest;
    newest = Math.max(newest ?? 0, ...posts.map((post) => post.id));
    const previousRepeats = repeats;
    repeats = new Map(posts.map((post) => [post.id, post.alert?.repeatCount ?? 0]));
    if (previous === null || channel.settings.unreadDot === "muted") return [];
    return posts.filter((post) => {
      if (post.notificationSuppressed) return false;
      if (
        post.id <= previous &&
        (post.alert?.repeatCount ?? 0) <= (previousRepeats.get(post.id) ?? 0)
      )
        return false;
      if (post.alert) {
        if (
          post.acknowledgedAt ||
          post.alert.dismissedAt ||
          (post.alert.snoozedUntil && Date.parse(post.alert.snoozedUntil) > Date.now())
        )
          return false;
        // The legacy notification adapter supplies these authors and already presents their alerts.
        if (post.author.kind === "agent" && post.author.id === `agent:${post.alert.threadId}`)
          return false;
        if (post.author.kind === "system" && /^(?:task|review|bookmark):/.test(post.author.id))
          return false;
      }
      return (
        channel.settings.notify === "every-post" ||
        (channel.settings.notify === "failures-and-warnings" &&
          (post.alert !== undefined || post.outcome === "warn" || post.outcome === "fail"))
      );
    });
  };
}
