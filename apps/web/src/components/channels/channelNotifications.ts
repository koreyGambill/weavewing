import type { Channel, ChannelPost, NotificationSeverity } from "@weave/contracts";

import { newAnswers } from "@weave/shared/feedPostState";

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

/** Emits answers to the user that arrive after the first page, where every post notifies. */
export function createChannelAnswerObserver() {
  let newest: number | null = null;
  let watched: ReadonlySet<number> = new Set();
  return (channel: Channel, posts: readonly ChannelPost[]) => {
    const previous = newest;
    // An older post moves up when one is deleted, with answers that are no news.
    const known = watched;
    const newestPost = Math.max(0, ...known);
    watched = new Set(posts.map(({ id }) => id));
    const ids = posts.flatMap((post) => post.replies?.map(({ id }) => id) ?? []);
    newest = Math.max(newest ?? 0, ...ids);
    const { notify, unreadDot } = channel.settings;
    if (previous === null || notify !== "every-post" || unreadDot === "muted") return [];
    const watching = posts.filter(({ id }) => known.has(id) || id > newestPost);
    return watching.flatMap((post) =>
      newAnswers(post.replies, post.newAnswersFrom)
        .filter(({ id }) => id > previous)
        .map((answer) => ({ post, answer })),
    );
  };
}

/** Names a toast the way the Feed names its post: P0 and P1 for alerts, the outcome for reports. */
export function channelNotificationLabel(
  source: "alert" | "post" | "answer",
  severity: NotificationSeverity,
): string {
  if (source === "alert")
    return severity === "critical" ? "P0" : severity === "warning" ? "P1" : "Alert";
  if (source === "answer") return "New answer";
  return severity === "critical" ? "Failed" : severity === "warning" ? "Warning" : "Channel post";
}
