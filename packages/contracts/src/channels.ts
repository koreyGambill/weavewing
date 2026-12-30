import * as Schema from "effect/Schema";
import {
  IsoDateTime,
  MessageId,
  NonNegativeInt,
  ProfileId,
  ProjectId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { GroupId, TrackerLinkUrl } from "./groups.ts";

export const ChannelId = Schema.String.check(Schema.isMaxLength(36), Schema.isUUID()).pipe(
  Schema.brand("ChannelId"),
);
export type ChannelId = typeof ChannelId.Type;
const ChannelPostId = Schema.Int.check(Schema.isGreaterThan(0));
const ChannelName = TrimmedNonEmptyString.check(Schema.isMaxLength(128));
export const ChannelSlug = Schema.String.check(
  Schema.isMaxLength(64),
  Schema.isPattern(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
);

/** The slug a channel name gets, which posts by name also match. Empty for a name of symbols only. */
export const channelSlugFor = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 64)
    .replace(/^-|-$/g, "");

const MAX_FEED_POST_CHANNELS = 20;

/**
 * The feeds a Post-to-feeds grant may post to, as channel slugs. Alerts is never one: an outside
 * poster must not raise the owner's alerts.
 */
export const FeedPostChannels = Schema.Array(
  ChannelSlug.check(
    Schema.makeFilter((slug: string) => slug !== "alerts", {
      expected: "a feed other than the built-in alerts channel",
    }),
  ),
).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(MAX_FEED_POST_CHANNELS),
  Schema.makeFilter((slugs) => new Set(slugs).size === slugs.length, {
    expected: "each channel once",
  }),
);
export type FeedPostChannels = typeof FeedPostChannels.Type;

const isFeedPostChannels = Schema.is(FeedPostChannels);

/** Channel names typed with commas or spaces, as a grant's slugs; null when they are not a valid set. */
export const feedChannelsFromText = (text: string): FeedPostChannels | null => {
  const slugs = [
    ...new Set(
      text
        .split(/[,\s]+/u)
        .map(channelSlugFor)
        .filter((slug) => slug.length > 0),
    ),
  ];
  return isFeedPostChannels(slugs) ? slugs : null;
};
const ChannelOutcome = Schema.Literals(["none", "ok", "warn", "fail"]);
const SingleParagraph = Schema.makeFilter(
  (value: string) => !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value),
  { expected: "one paragraph without control characters" },
);
const ChannelGuidance = Schema.String.check(SingleParagraph).pipe(
  Schema.decodeTo(TrimmedNonEmptyString.check(SingleParagraph, Schema.isMaxLength(280))),
);
const ChannelThreadId = TrimmedNonEmptyString.check(Schema.isMaxLength(256));

/** A server event a channel can subscribe to. The server writes the post. */
export const ChannelEventKind = Schema.Literals(["goal-finished", "initiative-done"]);
export type ChannelEventKind = typeof ChannelEventKind.Type;

/** An event kind a channel receives, optionally only from one project or initiative. */
export const ChannelSubscription = Schema.Struct({
  event: ChannelEventKind,
  from: Schema.optionalKey(
    Schema.Union([
      Schema.Struct({ kind: Schema.Literal("project"), projectId: ProjectId }),
      Schema.Struct({ kind: Schema.Literal("initiative"), groupId: GroupId }),
    ]),
  ),
});
export type ChannelSubscription = typeof ChannelSubscription.Type;
export const MAX_CHANNEL_SUBSCRIPTIONS = 20;

/** How a feed shows an open incident across the app. Amber is no choice: it means "needs you". */
export const ChannelBanner = Schema.Struct({
  size: Schema.Literals(["off", "compact", "large"]),
  color: Schema.Literals(["red", "neutral"]),
  /** Which incident stands in front when several are open. */
  priority: Schema.Literals(["high", "normal"]),
});
export type ChannelBanner = typeof ChannelBanner.Type;

const ChannelSettings = Schema.Struct({
  unreadDot: Schema.Literals(["bell-and-list", "list-only", "muted"]),
  notify: Schema.Literals(["never", "every-post", "failures-and-warnings"]),
  /**
   * What `unreadDot` is behind a mute, or the same as it. A server that knows it leaves it out only
   * for a mute from before it kept that. In a change it counts where `unreadDot` does not say it:
   * when that is `muted`, or with `keepUnreadDot`.
   */
  dotWhenUnmuted: Schema.optionalKey(Schema.Literals(["bell-and-list", "list-only"])),
  historyDays: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3650 })),
  raiseBell: Schema.Boolean,
  mustAcknowledge: Schema.Boolean,
  guidance: Schema.optionalKey(ChannelGuidance),
  postsPerHour: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 600 })),
  ),
  subscriptions: Schema.optionalKey(
    Schema.Array(ChannelSubscription).check(Schema.isMaxLength(MAX_CHANNEL_SUBSCRIPTIONS)),
  ),
  /** Always sent by a server that knows banners. Left out of a change, it stays as it is. */
  banner: Schema.optionalKey(ChannelBanner),
});
const ChannelAuthor = Schema.Struct({
  kind: Schema.Literals(["user", "agent", "system"]),
  id: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
});
const Timestamp = Schema.String.check(Schema.isMaxLength(32));
export const MAX_CHANNEL_BODY_BYTES = 16 * 1024;
const SnoozeTimestamp = IsoDateTime.check(
  Schema.isMaxLength(32),
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/),
  Schema.makeFilter((value) => Number.isFinite(Date.parse(value)), {
    expected: "a valid ISO date and time",
  }),
);
const bodyEncoder = new TextEncoder();
export const ChannelBody = Schema.String.check(
  Schema.isMaxLength(MAX_CHANNEL_BODY_BYTES),
  Schema.makeFilter((body) => bodyEncoder.encode(body).byteLength <= MAX_CHANNEL_BODY_BYTES, {
    expected: "at most 16 KiB of UTF-8 text",
  }),
);

const MAX_INCIDENT_NEED = 200;
/** What the user has to do, in one line. */
export const IncidentNeed = Schema.String.check(SingleParagraph).pipe(
  Schema.decodeTo(
    TrimmedNonEmptyString.check(SingleParagraph, Schema.isMaxLength(MAX_INCIDENT_NEED)),
  ),
);

/** Who said something about an incident. A program's name is its own claim, so clients call it one. */
export const IncidentAuthor = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("user") }),
  Schema.Struct({ kind: Schema.Literal("agent"), threadId: ChannelThreadId }),
  /** The name is null for a script on this machine. */
  Schema.Struct({ kind: Schema.Literal("program"), name: Schema.NullOr(Schema.String) }),
]);
export type IncidentAuthor = typeof IncidentAuthor.Type;

/** Something that went wrong and is not over until its sender, its worker or the user says so. */
export const ChannelIncident = Schema.Struct({
  id: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  /** The post that opened it, or its latest one. It may be gone by now. */
  postId: ChannelPostId,
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(120)),
  summary: Schema.String.check(Schema.isMaxLength(2000)),
  /** Who wrote the title and summary last. */
  saidBy: IncidentAuthor,
  /** Null while nobody said that the user is needed. */
  need: Schema.NullOr(Schema.String.check(Schema.isMaxLength(MAX_INCIDENT_NEED))),
  /** Who asked for that. Null when nobody did, and when the app itself did after a failed turn. */
  needBy: Schema.NullOr(IncidentAuthor),
  /** The agent that took it on. Whether it still works is for the thread's own state to say. */
  workerThreadId: Schema.NullOr(ChannelThreadId),
  openedAt: Timestamp,
  updatedAt: Timestamp,
  /** When the user was last newly needed or things got worse; a hidden banner then comes back. */
  loudAt: Timestamp,
  /** When the user acknowledged, dismissed or snoozed its alert; null while it waits to be seen. */
  seenAt: Schema.NullOr(Timestamp),
  endedAt: Schema.NullOr(Timestamp),
  /** Who said that it is over, which can be another than who wrote the text. */
  endedBy: Schema.NullOr(IncidentAuthor),
});
export type ChannelIncident = typeof ChannelIncident.Type;
export const MAX_CHANNEL_INCIDENTS = 20;

/** When a channel's mute ends; `forever` lasts until someone ends it. */
const ChannelMutedUntil = Schema.Union([Schema.Literal("forever"), SnoozeTimestamp]);
export type ChannelMutedUntil = typeof ChannelMutedUntil.Type;

/** Channel metadata and the retained unread count for this environment. */
/** Whose agents read and write a channel. The user sees every channel. */
export const ChannelProfiles = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("all") }),
  Schema.Struct({
    kind: Schema.Literal("profiles"),
    ids: Schema.Array(ProfileId).check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  }),
]);
export type ChannelProfiles = typeof ChannelProfiles.Type;

export const Channel = Schema.Struct({
  id: ChannelId,
  slug: ChannelSlug,
  name: ChannelName,
  kind: Schema.Literals(["feed", "alerts"]),
  /** While the channel is muted, `unreadDot` reads "muted" and what it was comes back afterwards. */
  settings: ChannelSettings,
  /** Absent while not muted, and for one that was muted before servers kept an end. */
  mutedUntil: Schema.optionalKey(ChannelMutedUntil),
  unreadHasIssues: Schema.Boolean,
  pendingOverrideCount: Schema.optionalKey(NonNegativeInt),
  unacknowledgedAlerts: Schema.optionalKey(
    Schema.Struct({ urgent: NonNegativeInt, important: NonNegativeInt }),
  ),
  unreadCount: NonNegativeInt,
  /**
   * Answers to the user that they have not seen, which `unreadCount` leaves out: how many, the oldest
   * post with one and the newest of them. Absent without any, in a muted channel and on servers that do not count them.
   */
  unreadAnswers: Schema.optionalKey(
    Schema.Struct({ count: NonNegativeInt, postId: ChannelPostId, answerId: Schema.Int }),
  ),
  unacknowledgedCount: NonNegativeInt,
  unacknowledgedAttentionCount: Schema.optionalKey(NonNegativeInt),
  /** The listening thread waits for a person: this many messages reached it without one. */
  listenerPausedAfter: Schema.optionalKey(NonNegativeInt),
  /** The listening thread, while messages wait because its folder could not be set up. */
  listenerWithoutFolder: Schema.optionalKey(ChannelThreadId),
  /** The thread that messages from outside this machine may wake here, if the owner allows it. */
  listenerOutsideThreadId: Schema.optionalKey(ChannelThreadId),
  readThroughPostId: Schema.optionalKey(Schema.NullOr(ChannelPostId)),
  /**
   * Where single posts differ from the read position: read ones after it, and ones anywhere that the
   * user marked as unread. Each such mark has its own number, by which `channel.mark-seen` names it.
   * A server that takes that command always sends both lists.
   */
  seenPosts: Schema.optionalKey(Schema.Array(ChannelPostId)),
  unreadPosts: Schema.optionalKey(
    Schema.Array(Schema.Struct({ postId: ChannelPostId, mark: Schema.Int })),
  ),
  /**
   * How many posts the user has yet to read, sent with the two lists. `unreadCount` counts for older
   * clients: what waits in Alerts, and elsewhere only posts after the position.
   */
  newPostCount: Schema.optionalKey(NonNegativeInt),
  /** How many of those are failures or warnings. */
  newIssueCount: Schema.optionalKey(NonNegativeInt),
  /** Rises with each change of a mark on a post, so that an open list of marks loads them again. */
  marksRevision: Schema.optionalKey(NonNegativeInt),
  postsRevision: Schema.optionalKey(NonNegativeInt),
  /** Absent for a channel of the first profile, and on servers without profiles. */
  belongsTo: Schema.optionalKey(ChannelProfiles),
  /** Set when posts by agents of other profiles do not wake the listening threads. */
  ownProfileWakesOnly: Schema.optionalKey(Schema.Literal(true)),
  latestPostAt: Schema.NullOr(Timestamp),
  /**
   * Open incidents, those the user has not seen first, then those that ended lately, each newest
   * first. Absent when there are none.
   */
  incidents: Schema.optionalKey(
    Schema.Array(ChannelIncident).check(Schema.isMaxLength(MAX_CHANNEL_INCIDENTS)),
  ),
  /** How many more are open than `incidents` has room for. */
  incidentsLeftOut: Schema.optionalKey(NonNegativeInt),
});
export type Channel = typeof Channel.Type;

/** What happened and what it is about, on a post the server wrote for a subscribed event. */
export const ChannelPostEvent = Schema.Struct({
  kind: ChannelEventKind,
  /** The thread or group name shown beside the event kind. */
  subject: TrimmedNonEmptyString.check(Schema.isMaxLength(512)),
  threadId: Schema.NullOr(ChannelThreadId),
  groupId: Schema.NullOr(GroupId),
});

/**
 * What a post about a goal the user keeps checking is about. It is no `ChannelPostEvent`, because
 * older clients refuse a whole page over an event kind they do not know.
 */
export const ChannelPostGoalCheck = Schema.Struct({
  /** The goal's name when it was posted. */
  subject: ChannelPostEvent.fields.subject,
  groupId: GroupId,
  /** The arc to open the goal in. */
  arcId: Schema.NullOr(GroupId),
  /** The look that confirmed it, or the agent that removed the goal. */
  threadId: ChannelPostEvent.fields.threadId,
});

/**
 * The sandboxed HTML page a post shows in place of its body. The body stays the post's text for
 * notifications, search and clients that do not know pages.
 */
export const ChannelPostPage = Schema.Struct({
  attachmentId: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  /** The height to reserve before the page loads, in CSS pixels. */
  height: NonNegativeInt,
  /** Heights measured at common widths, as [width, height]. */
  heights: Schema.optionalKey(
    Schema.Array(Schema.Tuple([NonNegativeInt, NonNegativeInt])).check(Schema.isMaxLength(24)),
  ),
});
export type ChannelPostPage = typeof ChannelPostPage.Type;

const postFields = {
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(120)),
  body: ChannelBody,
  outcome: ChannelOutcome,
  link: Schema.optionalKey(TrackerLinkUrl),
  linkLabel: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
};

const PostTaker = Schema.Struct({
  threadId: ChannelThreadId,
  passedTo: Schema.optionalKey(ChannelThreadId),
});
/** The listening thread a post reached, and the thread it says it passed the post to. */
export const ChannelPostTaken = Schema.Struct({
  ...PostTaker.fields,
  /** The same for the listening threads of other profiles that it reached too. */
  alsoBy: Schema.optionalKey(Schema.Array(PostTaker)),
});
export type ChannelPostTaken = typeof ChannelPostTaken.Type;

/** Messages in a row that reach a feed's listening thread without a person, before it pauses. */
export const MAX_LISTENER_MESSAGES = 10;
/** The same across all feeds one thread listens to, so feeds cannot keep each other going. */
export const MAX_LISTENER_THREAD_MESSAGES = 20;

const PostedThrough = Schema.Struct({
  kind: Schema.Literal("feed-grant"),
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
});

/**
 * Whether a message was written on this machine or came from outside it, through a sign-in or from
 * a linked machine's work. Absent when that was not recorded: say nothing about it then.
 */
const ChannelMessageOrigin = Schema.optionalKey(Schema.Literals(["here", "outside"]));

export const MAX_CHANNEL_REPLIES = 100;
export const ChannelReplyBody = TrimmedNonEmptyString.check(Schema.isMaxLength(4_000));

/** An answer under a post, oldest first. */
export const ChannelReply = Schema.Struct({
  id: Schema.Int,
  author: ChannelAuthor,
  body: ChannelReplyBody,
  createdAt: Timestamp,
  postedThrough: Schema.optionalKey(PostedThrough),
  refusedBy: Schema.optionalKey(ChannelThreadId),
  origin: ChannelMessageOrigin,
  /** The profile its author was in when it was written; absent for the first. */
  authorProfileId: Schema.optionalKey(ProfileId),
});
export type ChannelReply = typeof ChannelReply.Type;

/** A retained report with server-assigned attribution and creation time. */
export const ChannelPost = Schema.Struct({
  ...postFields,
  id: ChannelPostId,
  channelId: ChannelId,
  author: ChannelAuthor,
  createdAt: Timestamp,
  /** Saved, or the user's to-do. Older clients know only `flagged`, which means saved. */
  mark: Schema.optionalKey(Schema.Literals(["saved", "todo", "done"])),
  flagged: Schema.Boolean,
  notificationSuppressed: Schema.optionalKey(Schema.Boolean),
  acknowledgedAt: Schema.NullOr(Timestamp),
  acknowledgedBy: Schema.NullOr(ChannelAuthor),
  alert: Schema.optionalKey(
    Schema.Struct({
      importance: Schema.Literals(["urgent", "important"]),
      threadId: Schema.NullOr(ChannelThreadId),
      dismissedAt: Schema.NullOr(Timestamp),
      snoozedUntil: Schema.NullOr(Timestamp),
      repeatCount: NonNegativeInt,
      requiresAcknowledgment: Schema.optionalKey(Schema.Literal(true)),
      need: Schema.optionalKey(Schema.String),
    }),
  ),
  /**
   * Set on a feed post whose sender repeated the same linked report: how many times it was posted
   * in all, and when it was last posted. A repeat never moves the post or marks it unread.
   */
  repeat: Schema.optionalKey(
    Schema.Struct({
      occurrences: NonNegativeInt,
      lastSeenAt: Timestamp,
    }),
  ),
  /** Set on a post the server wrote for a subscribed event. */
  event: Schema.optionalKey(ChannelPostEvent),
  goalCheck: Schema.optionalKey(ChannelPostGoalCheck),
  page: Schema.optionalKey(ChannelPostPage),
  /**
   * Set on the alert of a due reminder: the saved message, in the alert's thread. The title and body
   * never repeat its text, because system notifications show those.
   */
  reminder: Schema.optionalKey(
    Schema.Struct({ messageId: MessageId, excerpt: Schema.optionalKey(Schema.String) }),
  ),
  /**
   * Set on a post from an outside agent or linked environment that holds only a Post-to-feeds
   * grant. The name is the one the grant was issued under here, never one the poster chose.
   */
  postedThrough: Schema.optionalKey(PostedThrough),
  /**
   * Written by the user's own script, which the author names. Its `origin` is still `outside`,
   * because the script can pass on text from strangers; only what people read differs.
   */
  script: Schema.optionalKey(Schema.Literal(true)),
  /**
   * Set on a post that an automation keeps up to date in place: when its content is from, and when
   * and why a later run could not renew it.
   */
  kept: Schema.optionalKey(
    Schema.Struct({
      at: Timestamp,
      failedAt: Schema.optionalKey(Timestamp),
      problem: Schema.optionalKey(Schema.String),
    }),
  ),
  replies: Schema.optionalKey(Schema.Array(ChannelReply)),
  /** The first answer the user has not seen: from here on, all but the user's own are new. */
  newAnswersFrom: Schema.optionalKey(ChannelReply.fields.id),
  /** The profile its author was in when it was written; absent for the first. */
  authorProfileId: Schema.optionalKey(ProfileId),
  taken: Schema.optionalKey(ChannelPostTaken),
  origin: ChannelMessageOrigin,
  /** The listening thread it did not wake, because that thread may do more than its author. */
  refusedBy: Schema.optionalKey(ChannelThreadId),
  /** Its incident is open, also where the channel had no room to send that incident. */
  incidentOpen: Schema.optionalKey(Schema.Literal(true)),
});
export type ChannelPost = typeof ChannelPost.Type;

/** Subscribe for complete snapshots of the environment's channel list. */
export const ChannelList = Schema.Array(Channel);
export type ChannelList = typeof ChannelList.Type;

/** Post to a named channel, creating the feed on first use. */
export const ChannelPostInput = Schema.Struct({
  name: ChannelName,
  ...postFields,
  body: Schema.optionalKey(ChannelBody),
  outcome: Schema.optionalKey(ChannelOutcome),
  importance: Schema.optionalKey(Schema.Literals(["urgent", "important"])),
  dedupeKey: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(200))),
  /** What the user has to do about the incident this reports. */
  need: Schema.optionalKey(IncidentNeed),
});
export type ChannelPostInput = typeof ChannelPostInput.Type;

/** What an agent's thread says about the open incident of a post. It names that post. */
export const ChannelIncidentUpdate = Schema.Struct({
  channelId: ChannelId,
  postId: ChannelPostId,
  /** Puts the calling thread on it. */
  takeOn: Schema.optionalKey(Schema.Boolean),
  title: Schema.optionalKey(postFields.title),
  body: Schema.optionalKey(ChannelBody),
  /** Null: the user is not needed any more. */
  need: Schema.optionalKey(Schema.NullOr(IncidentNeed)),
  resolved: Schema.optionalKey(Schema.Boolean),
});
export type ChannelIncidentUpdate = typeof ChannelIncidentUpdate.Type;

/** Names one send, so a repeat of it after a lost connection is not stored a second time. */
export const ChannelRequestId = Schema.String.check(Schema.isMaxLength(36), Schema.isUUID());

/** What a signed-in client posts. Servers from before `feedWriting` know only the name. */
export const ChannelPublishInput = Schema.Struct({
  ...ChannelPostInput.fields,
  /** Posts to this channel and no other, even if a new one has its name. */
  channelId: Schema.optionalKey(ChannelId),
  requestId: Schema.optionalKey(ChannelRequestId),
});
export type ChannelPublishInput = typeof ChannelPublishInput.Type;

export const ChannelPostsInput = Schema.Struct({
  channelId: ChannelId,
  before: Schema.optionalKey(ChannelPostId),
  postId: Schema.optionalKey(ChannelPostId),
  notificationId: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(256))),
  unacknowledged: Schema.optionalKey(Schema.Boolean),
  flagged: Schema.optionalKey(Schema.Boolean),
  /** Only the user's open to-dos, on a server that sends `Channel.seenPosts`. */
  todo: Schema.optionalKey(Schema.Boolean),
  /** Only posts authored by or about this thread. */
  threadId: Schema.optionalKey(ChannelThreadId),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
});
export type ChannelPostsInput = typeof ChannelPostsInput.Type;

/** Newest first. Pass nextCursor as before to continue, even if the cursor post was pruned. */
export const ChannelPostsPage = Schema.Struct({
  posts: Schema.Array(ChannelPost),
  nextCursor: Schema.NullOr(ChannelPostId),
});
export type ChannelPostsPage = typeof ChannelPostsPage.Type;

export const ChannelDispatchInput = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("channel.create"),
    name: ChannelName,
    settings: Schema.optionalKey(ChannelSettings),
  }),
  /**
   * The user had these posts on screen, whatever lies before them. One marked as unread is read only
   * with the number of that mark, so a newer mark stays, and a snoozed alert stays unread.
   */
  Schema.Struct({
    type: Schema.Literal("channel.mark-seen"),
    channelId: ChannelId,
    posts: Schema.Array(
      Schema.Struct({ postId: ChannelPostId, mark: Schema.optionalKey(Schema.Int) }),
    ).check(Schema.isMinLength(1), Schema.isMaxLength(100)),
  }),
  /** The user marks one post as read or unread by hand. A snoozed alert stays unread. */
  Schema.Struct({
    type: Schema.Literal("channel.mark-post"),
    channelId: ChannelId,
    postId: ChannelPostId,
    seen: Schema.Boolean,
  }),
  /**
   * Everything up to this post is read, except snoozed alerts and what the user marked as unread.
   * With `everything`, the user asked for it, and those marks go too.
   */
  Schema.Struct({
    type: Schema.Literal("channel.mark-read"),
    channelId: ChannelId,
    postId: ChannelPostId,
    everything: Schema.optionalKey(Schema.Boolean),
    /** How long ago the user decided. An alert that slept then stays unread. */
    decidedMsAgo: Schema.optionalKey(NonNegativeInt),
  }),
  /**
   * The user has seen the answers up to this one: under the post where it was on screen, or, without
   * a post, in the whole channel, up to `unreadAnswers.answerId` when they mark all as read. Send it
   * only for a post with `newAnswersFrom` or a channel with `unreadAnswers`.
   */
  Schema.Struct({
    type: Schema.Literal("channel.mark-answers-read"),
    channelId: ChannelId,
    postId: Schema.optionalKey(ChannelPostId),
    answerId: ChannelReply.fields.id,
  }),
  Schema.Struct({
    type: Schema.Literal("channel.set-settings"),
    channelId: ChannelId,
    settings: ChannelSettings,
    /** The user left "Unread dot" alone, so it and any mute stay whatever `unreadDot` says. */
    keepUnreadDot: Schema.optionalKey(Schema.Boolean),
    /** The user left the notification choice alone, so `notify`, `unreadDot` and any mute stay. */
    keepNotify: Schema.optionalKey(Schema.Boolean),
  }),
  /** Mutes the channel for that long by the server's clock, or ends its mute with null. Needs `channelMute`. */
  Schema.Struct({
    type: Schema.Literal("channel.mute"),
    channelId: ChannelId,
    forMinutes: Schema.NullOr(
      Schema.Union([
        Schema.Literal("forever"),
        Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 525_600 })),
      ]),
    ),
  }),
  Schema.Struct({
    type: Schema.Literal("channel.post-action"),
    channelId: ChannelId,
    postId: ChannelPostId,
    action: Schema.Union([
      Schema.Struct({
        type: Schema.Literals([
          "acknowledge",
          "unacknowledge",
          "flag",
          "unflag",
          "delete",
          "dismiss",
          "restore",
          "unsnooze",
          "end-incident",
        ]),
      }),
      Schema.Struct({ type: Schema.Literal("snooze"), until: SnoozeTimestamp }),
      Schema.Struct({
        type: Schema.Literal("reply"),
        body: ChannelReplyBody,
        requestId: Schema.optionalKey(ChannelRequestId),
      }),
    ]),
  }),
  Schema.Struct({
    type: Schema.Literal("channel.rename"),
    channelId: ChannelId,
    name: ChannelName,
  }),
  Schema.Struct({ type: Schema.Literal("channel.delete"), channelId: ChannelId }),
  Schema.Struct({ type: Schema.Literal("channel.resume-listener"), channelId: ChannelId }),
  /**
   * Lets messages from outside this machine wake this listening thread, or null for none. It names
   * the thread, so the permission ends when another one listens. Needs `access:write`.
   */
  Schema.Struct({
    type: Schema.Literal("channel.set-listener-outside"),
    channelId: ChannelId,
    threadId: Schema.NullOr(ChannelThreadId),
  }),
  /** Whose agents read and write it. Alerts belong to every profile. Needs `access:write`. */
  Schema.Struct({
    type: Schema.Literal("channel.set-profiles"),
    channelId: ChannelId,
    belongsTo: ChannelProfiles,
  }),
  /** Whether agents of other profiles wake the listening threads. Needs `access:write`. */
  Schema.Struct({
    type: Schema.Literal("channel.set-other-profiles-wake"),
    channelId: ChannelId,
    wake: Schema.Boolean,
  }),
]);
export type ChannelDispatchInput = typeof ChannelDispatchInput.Type;

export class ChannelError extends Schema.TaggedError<ChannelError>()("ChannelError", {
  reason: Schema.Literals([
    "channel-not-found",
    "channel-name-taken",
    "channel-name-unavailable",
    "channel-limit",
    "unacknowledged-limit",
    "rate-limited",
    "channel-name-reserved",
    "post-not-found",
    "built-in",
    "invalid-input",
    "storage",
    "channel-not-allowed",
    "poster-rate-limited",
    "incident-over",
    "incident-taken",
    "not-your-incident",
    "request-mismatch",
  ]),
  // Set on rate-limited, so the message can name the channel and its limit.
  channel: Schema.optionalKey(ChannelName),
  postsPerHour: Schema.optionalKey(NonNegativeInt),
  /** Set on both limits: when the next post fits, counted from the refusal. */
  retryInMinutes: Schema.optionalKey(NonNegativeInt),
  /** Set on channel-not-allowed: the feeds the poster's grant allows. */
  allowedChannels: Schema.optionalKey(Schema.Array(ChannelSlug)),
}) {
  override get message(): string {
    const again =
      this.retryInMinutes === undefined
        ? "Try again later."
        : `Try again in ${this.retryInMinutes} ${this.retryInMinutes === 1 ? "minute" : "minutes"}.`;
    switch (this.reason) {
      case "channel-not-allowed":
        return `This sign-in may post only to ${(this.allowedChannels ?? []).join(", ") || "no channels"}${this.channel === undefined ? "" : `, not ${this.channel}`}. Ask whoever issued its code to add the channel.`;
      case "poster-rate-limited":
        return `This sign-in may post at most ${this.postsPerHour ?? "a few"} times an hour. ${again}`;
      case "request-mismatch":
        return "Something else was already sent under this request. Send it again as a new one.";
      case "unacknowledged-limit":
        return "Acknowledge existing posts before posting more to this channel.";
      case "channel-limit":
        return "This environment has reached its channel limit.";
      case "rate-limited":
        return this.channel === undefined || this.postsPerHour === undefined
          ? `This channel has reached its hourly post limit. ${again}`
          : `${this.channel} takes at most ${this.postsPerHour} posts an hour. ${again}`;
      case "channel-name-taken":
        return "A channel already uses that name.";
      case "channel-name-unavailable":
        return "This name isn't available.";
      case "channel-name-reserved":
        return "That name is reserved for the built-in Alerts channel.";
      case "channel-not-found":
        return "The channel no longer exists.";
      case "post-not-found":
        return "This post was deleted or has expired.";
      case "built-in":
        return "The built-in alerts channel cannot be deleted.";
      case "invalid-input":
        return "The channel input is invalid.";
      case "incident-over":
        return "This alert has no open incident. It is over, or it never was one.";
      case "incident-taken":
        return "Another agent is on this alert and still working.";
      case "not-your-incident":
        return "Only its sender and the agent that took it on may do that. Take it on first.";
      case "storage":
        return "The channel data could not be saved or read.";
    }
  }
}
