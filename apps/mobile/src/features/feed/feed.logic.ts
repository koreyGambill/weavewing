import type { Channel, ChannelPost, ChannelPostPage, EnvironmentId } from "@weave/contracts";
import { postsForButton } from "@weave/shared/channelNotify";
import { unreadPostCount } from "@weave/shared/feedPostState";
import { HTML_RENDER_MAX_HEIGHT, htmlRenderFrameHeight } from "@weave/shared/htmlRender";

export function feedAttention(channels: Iterable<Channel>) {
  let urgent = 0;
  let important = 0;
  let unread = 0;
  for (const channel of channels) {
    const { raiseBell, mustAcknowledge, unreadDot } = channel.settings;
    const muted = unreadDot === "muted";
    if (channel.kind === "alerts") {
      if (raiseBell && !muted) {
        urgent += channel.unacknowledgedAlerts?.urgent ?? 0;
        important +=
          channel.unacknowledgedAlerts?.important ??
          channel.unacknowledgedAttentionCount ??
          channel.unacknowledgedCount;
      } else {
        important += channel.pendingOverrideCount ?? 0;
      }
      continue;
    }
    if (muted) continue;
    // An answer to the user is news to them, also where posts show only in the list.
    unread += channel.unreadAnswers?.count ?? 0;
    // What waits for the user always counts, also what may not pop up. `raiseBell` is a choice for
    // Alerts alone by now.
    if (mustAcknowledge) important += channel.unacknowledgedCount;
    unread += postsForButton(channel, unreadPostCount(channel));
  }
  return { urgent, important, unread };
}

/** What a computer's Feed asks for; an older server has only `legacyUnread`. */
export type FeedAttention = ReturnType<typeof feedAttention> & { readonly legacyUnread: number };

/** The button's number: what must be acknowledged or else what is unread, and older servers' alerts. */
export const feedCount = ({ urgent, important, unread, legacyUnread }: FeedAttention) =>
  (urgent + important || unread) + legacyUnread;

/** An enabled computer the app cannot reach, with what its Feed last asked for if that is known. */
export interface OfflineFeed {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly lastKnown: FeedAttention | null;
}

/**
 * Each computer's latest Feed counts. One that is offline, or whose Feed is still loading
 * (`attention: null`), keeps the counts it last sent. Returns `previous` when nothing changed.
 */
export function rememberFeedAttention(
  previous: ReadonlyMap<EnvironmentId, FeedAttention>,
  environments: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly attention: FeedAttention | null;
  }>,
): ReadonlyMap<EnvironmentId, FeedAttention> {
  const next = new Map<EnvironmentId, FeedAttention>();
  for (const { environmentId, attention } of environments) {
    const known = attention ?? previous.get(environmentId);
    if (known !== undefined) next.set(environmentId, known);
  }
  const unchanged =
    next.size === previous.size &&
    [...next].every(([environmentId, { urgent, important, unread, legacyUnread }]) => {
      const known = previous.get(environmentId);
      return (
        known?.urgent === urgent &&
        known.important === important &&
        known.unread === unread &&
        known.legacyUnread === legacyUnread
      );
    });
  return unchanged ? previous : next;
}

export function sumFeedAttention(counts: Iterable<FeedAttention>): FeedAttention {
  const total = { urgent: 0, important: 0, unread: 0, legacyUnread: 0 };
  for (const { urgent, important, unread, legacyUnread } of counts) {
    total.urgent += urgent;
    total.important += important;
    total.unread += unread;
    total.legacyUnread += legacyUnread;
  }
  return total;
}

export function isMissingChannelSubscription(error: string) {
  return error.includes("Unknown request tag: channels.subscribe");
}

export type FeedFilter = "all" | "unacknowledged" | "flagged" | "snoozed" | "dismissed";

/**
 * The filters a channel offers. Without required acknowledgment every post counts as
 * unacknowledged, so that filter is offered only while selected.
 */
export function feedFilterOptions(
  channel: Pick<Channel, "kind" | "settings">,
  selected: FeedFilter,
): ReadonlyArray<{ readonly value: FeedFilter; readonly label: string }> {
  return [
    { value: "all", label: "All" },
    ...(channel.settings.mustAcknowledge || selected === "unacknowledged"
      ? [{ value: "unacknowledged" as const, label: "Unacknowledged" }]
      : []),
    { value: "flagged", label: "Flagged" },
    ...(channel.kind === "alerts"
      ? [
          { value: "snoozed" as const, label: "Snoozed" },
          { value: "dismissed" as const, label: "Dismissed" },
        ]
      : []),
  ];
}

export function postMatchesFeedFilter(post: ChannelPost, filter: FeedFilter, now: number) {
  if (!post.alert) return true;
  if (post.alert.dismissedAt) return filter === "dismissed";
  if (post.alert.snoozedUntil && Date.parse(post.alert.snoozedUntil) > now) {
    return filter === "snoozed";
  }
  return filter !== "dismissed" && filter !== "snoozed";
}

/** The earliest snooze among `posts` that ends after `now`, in epoch ms. */
export function nextSnoozeWake(posts: readonly ChannelPost[], now: number) {
  let next: number | null = null;
  for (const post of posts) {
    const until = post.alert?.snoozedUntil ? Date.parse(post.alert.snoozedUntil) : Number.NaN;
    if (until > now && (next === null || until < next)) next = until;
  }
  return next;
}

/** Where a channel belongs in the list, and what waits in it. */
export interface ChannelNeed {
  readonly section: "acknowledge" | "unread" | "quiet";
  readonly count: number;
  /** Its posts wait to be acknowledged, not only read. */
  readonly acknowledges: boolean;
  readonly urgent: boolean;
}

/** A muted channel stays quiet but keeps its count, unless an agent asks past the muting. */
export function channelNeed(channel: Channel): ChannelNeed {
  const muted = channel.settings.unreadDot === "muted";
  const answers = muted ? 0 : (channel.unreadAnswers?.count ?? 0);
  // New answers show there once nothing is left to acknowledge.
  const acknowledges =
    (channel.kind === "alerts" || channel.settings.mustAcknowledge) &&
    (channel.unacknowledgedCount > 0 || answers === 0);
  const overrides = channel.kind === "alerts" ? (channel.pendingOverrideCount ?? 0) : 0;
  const count = acknowledges
    ? channel.unacknowledgedCount
    : muted
      ? 0
      : answers + (channel.settings.mustAcknowledge ? 0 : unreadPostCount(channel));
  const quiet = muted ? overrides === 0 : count === 0;
  return {
    section: quiet ? "quiet" : acknowledges ? "acknowledge" : "unread",
    count,
    acknowledges,
    urgent: !quiet && (channel.unacknowledgedAlerts?.urgent ?? 0) > 0,
  };
}

const FEED_SECTIONS = [
  { kind: "acknowledge", title: "Needs you" },
  { kind: "unread", title: "New posts" },
  { kind: "quiet", title: "Nothing new" },
] as const satisfies ReadonlyArray<{
  kind: ChannelNeed["section"];
  title: string;
}>;

const newestFirst = (left: Channel, right: Channel) =>
  (Date.parse(right.latestPostAt ?? "") || 0) - (Date.parse(left.latestPostAt ?? "") || 0);

/** The channels by what they hold for the user, newest first and urgent before that. */
export function feedSections<Entry extends { readonly channel: Channel }>(
  entries: ReadonlyArray<Entry>,
) {
  const rows = entries.map((entry) => ({ ...entry, need: channelNeed(entry.channel) }));
  return FEED_SECTIONS.flatMap(({ kind, title }) => {
    const section = rows
      .filter(({ need }) => need.section === kind)
      .sort(
        (left, right) =>
          Number(right.need.urgent) - Number(left.need.urgent) ||
          newestFirst(left.channel, right.channel),
      );
    return section.length === 0 ? [] : [{ kind, title, rows: section }];
  });
}

/**
 * How tall a post's page is at this width, or null when its computer never measured it. The height
 * beside the measured ones only stands in for missing ones, so it does not limit them.
 */
export const feedPageHeight = (page: ChannelPostPage, title: string, width: number) =>
  page.heights === undefined || page.heights.length === 0
    ? null
    : htmlRenderFrameHeight({ ...page, title, height: HTML_RENDER_MAX_HEIGHT }, width);

/**
 * Whether posts show their pages. Not on Android yet: the test with hostile pages, which checks that
 * nothing in one reaches the outside, has only run on iOS. Posts there show their text.
 */
export const showsFeedPages = (os: string) => os === "ios";

/**
 * The posts whose pages are open: those on screen and the next page on either side. Each open page
 * is a browser of its own, so the rest keep only their frame. `posts` runs down the screen; before
 * the list has said which of them it shows, it stands at its end.
 */
export function openFeedPages(
  posts: readonly Pick<ChannelPost, "id" | "page">[],
  onScreen: readonly number[] | null,
): readonly number[] {
  const isShown = ({ id }: Pick<ChannelPost, "id">) => onScreen?.includes(id) === true;
  const end = posts.length - 1;
  const [first, last] = posts.some(isShown)
    ? [posts.findIndex(isShown), posts.findLastIndex(isShown)]
    : [end, end];
  const before = posts.slice(0, Math.max(0, first)).findLast(({ page }) => page);
  const after = posts.slice(last + 1).find(({ page }) => page);
  return [before, ...posts.slice(Math.max(0, first), last + 1), after].flatMap((post) =>
    post?.page ? [post.id] : [],
  );
}

/**
 * Whether a page's web view is a private one. On Android a private view first clears the cookies of
 * every web view in the app; the page has none to keep apart anyway.
 */
export const feedPageViewIsPrivate = (os: string) => os === "ios";
