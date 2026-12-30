import { ThreadId, type ChannelPost, type ChannelReply } from "@weave/contracts";
import { cleanSenderName, recordedSenderName } from "@weave/shared/feedSender";
import { feedCount, type FeedAttention, type OfflineFeed } from "./feed.logic";

export function feedBellLabel(
  { urgent, important, unread, legacyUnread }: FeedAttention,
  failed: boolean,
  offline: ReadonlyArray<OfflineFeed> = [],
) {
  const parts = ["Channels"];
  if (urgent) parts.push(`${urgent} urgent to acknowledge`);
  if (important) parts.push(`${important} important to acknowledge`);
  const totalUnread = unread + legacyUnread;
  if (totalUnread) parts.push(`${totalUnread} unread`);
  // A failing stream's zero proves nothing, so the label says so.
  if (parts.length === 1 && failed) parts.push("could not load");
  const lastKnown = offline.filter((feed) => hasAttention(feed.lastKnown));
  const unknown = offline.filter((feed) => !hasAttention(feed.lastKnown));
  if (lastKnown.length > 0) parts.push(`last known counts from ${labels(lastKnown)}, offline now`);
  if (unknown.length > 0) parts.push(`can't reach ${labels(unknown)}`);
  return parts.join(", ");
}

const hasAttention = (count: FeedAttention | null) => count !== null && feedCount(count) > 0;

const labels = (feeds: ReadonlyArray<OfflineFeed>) => feeds.map(({ label }) => label).join(", ");

/** What stands in for the channels of a computer the app cannot reach. */
export function offlineFeedText({ label, lastKnown }: OfflineFeed) {
  const unreachable = `Can't reach ${label}.`;
  if (lastKnown === null) return unreachable;
  const { urgent, important, unread, legacyUnread } = lastKnown;
  const counted = (count: number, kind: string) =>
    count > 0 ? [`${count} ${kind}${count === 1 ? "" : "s"}`] : [];
  const pressing = [...counted(urgent, "urgent alert"), ...counted(important, "important post")];
  const waiting = pressing.length > 0 ? pressing : counted(unread + legacyUnread, "unread post");
  if (waiting.length === 0)
    return `${unreachable} Nothing was waiting when the connection was lost.`;
  const verb = waiting.length === 1 && waiting[0]!.startsWith("1 ") ? "was" : "were";
  return `${unreachable} ${waiting.join(" and ")} ${verb} waiting when the connection was lost.`;
}

/** Who a post is from. What came from outside says so first, so no name can hide or imitate it. */
export function feedPostSender(
  post: Pick<ChannelPost, "author" | "postedThrough" | "origin" | "script">,
) {
  if (post.script === true) return cleanSenderName(post.author.id);
  if (post.postedThrough !== undefined)
    return `Outside · ${cleanSenderName(post.postedThrough.name)} · channel grant`;
  const name = recordedSenderName(post);
  return post.origin === "outside" ? `Outside · ${name}` : name;
}

/** How often the sender posted a folded report and when it last did, or null for a single post. */
export function feedPostRepeatLabel(post: Pick<ChannelPost, "createdAt" | "repeat">) {
  if (post.repeat === undefined) return null;
  const last = new Date(post.repeat.lastSeenAt);
  const time = last.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const sameDay = last.toDateString() === new Date(post.createdAt).toDateString();
  return `Posted ${post.repeat.occurrences} times, last ${sameDay ? time : `${last.toLocaleDateString()} ${time}`}`;
}

/** The day a post is from, as someone would say it. */
export function feedDayLabel(createdAt: string, now: Date) {
  const at = new Date(createdAt);
  const midnight = (date: Date) =>
    new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const daysAgo = Math.round((midnight(now) - midnight(at)) / 86_400_000);
  if (daysAgo === 0) return "Today";
  if (daysAgo === 1) return "Yesterday";
  return at.toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    ...(at.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  });
}

/** The thread behind a message, or null when no agent wrote it. Alerts prefix its id. */
export const feedAuthorThread = ({ kind, id }: ChannelPost["author"]) =>
  kind === "agent" ? ThreadId.make(id.replace(/^agent:/, "")) : null;

/** Who wrote a post or an answer. `threadTitle` names the agent's thread, when it is known. */
export function feedAuthorName(
  message: Pick<ChannelReply, "author" | "postedThrough" | "origin">,
  threadTitle: string | undefined,
) {
  const outside = message.origin === "outside" || message.postedThrough !== undefined;
  if (message.author.kind === "user" && !outside) return "You";
  if (message.author.kind !== "agent") return feedPostSender(message);
  const name = threadTitle?.trim() || "An agent";
  return outside ? `Outside · ${name}` : name;
}

/** When an answer was written: the time alone on the same day. */
export function feedAnswerTime(createdAt: string, now: Date) {
  const time = new Date(createdAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const day = feedDayLabel(createdAt, now);
  return day === "Today" ? time : `${day}, ${time}`;
}

/** When something ends: "14:30", "tomorrow at 14:30" or a date with its time. */
export function feedUpcomingTime(iso: string, now: Date) {
  const at = new Date(iso);
  const time = at.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  if (at.toDateString() === now.toDateString()) return time;
  if (at.toDateString() === tomorrow.toDateString()) return `tomorrow at ${time}`;
  return `${feedDayLabel(iso, now)}, ${time}`;
}

/** Who a post reached. A null title is a thread that was deleted since; no receiver, not passed on. */
export const feedTakenText = (taker: string | null, receiver: string | null | undefined) =>
  `${taker ?? "A deleted thread"} took this${
    receiver === undefined ? "" : ` and passed it to ${receiver ?? "a deleted thread"}`
  }.`;

export const feedRefusedText = (thread: string | null) =>
  `Didn’t wake ${thread ?? "a deleted thread"}: its permissions are wider than this agent’s.`;

/** An answer's beginning as plain text, for a line or two under its post. */
export const feedAnswerPreview = (body: string) =>
  body
    // More than two lines ever hold, so long answers cost nothing here.
    .slice(0, 500)
    .replace(/!?\[([^\]\n]*)\]\([^)\n]*\)/g, "$1")
    .replace(/^\s*(?:#{1,6}|>|[-*+]|\d+\.)\s+/gm, "")
    .replace(/\*\*|__|~~|`+/g, "")
    .replace(/(^|\s)[*_](?=\S)|(\S)[*_](?=\s|[.,;:!?]|$)/g, "$1$2")
    .replace(/\s+/g, " ")
    .trim();
