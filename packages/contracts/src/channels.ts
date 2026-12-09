import * as Schema from "effect/Schema";
import { NonNegativeInt, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { TrackerLinkUrl } from "./groups.ts";

const ChannelId = Schema.String.check(Schema.isMaxLength(36), Schema.isUUID()).pipe(
  Schema.brand("ChannelId"),
);
const ChannelPostId = Schema.Int.check(Schema.isGreaterThan(0));
const ChannelName = TrimmedNonEmptyString.check(Schema.isMaxLength(128));
const ChannelSlug = Schema.String.check(
  Schema.isMaxLength(64),
  Schema.isPattern(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
);
const ChannelSeverity = Schema.Literals(["info", "warning", "critical"]);
const ChannelAuthor = Schema.Struct({
  kind: Schema.Literals(["user", "agent", "system"]),
  id: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
});
const Timestamp = Schema.String.check(Schema.isMaxLength(32));
const bodyEncoder = new TextEncoder();
const ChannelBody = Schema.String.check(
  Schema.isMaxLength(4096),
  Schema.makeFilter((body) => bodyEncoder.encode(body).byteLength <= 4096, {
    expected: "at most 4096 UTF-8 bytes",
  }),
);

/** Channel metadata and the retained unread count for this environment. */
export const Channel = Schema.Struct({
  id: ChannelId,
  slug: ChannelSlug,
  name: ChannelName,
  kind: Schema.Literals(["feed", "alerts"]),
  muted: Schema.Boolean,
  notify: Schema.Boolean,
  unreadCount: NonNegativeInt,
  latestPostAt: Schema.NullOr(Timestamp),
});
export type Channel = typeof Channel.Type;

const postFields = {
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  body: ChannelBody,
  severity: ChannelSeverity,
  sourceUrl: Schema.optionalKey(TrackerLinkUrl),
  sourceLabel: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
};

/** A retained report with server-assigned attribution and creation time. */
export const ChannelPost = Schema.Struct({
  ...postFields,
  id: ChannelPostId,
  channelId: ChannelId,
  author: ChannelAuthor,
  createdAt: Timestamp,
  alert: Schema.optionalKey(
    Schema.Struct({
      threadId: Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(256))),
      acknowledgedAt: Schema.NullOr(Timestamp),
      dismissedAt: Schema.NullOr(Timestamp),
      snoozedUntil: Schema.NullOr(Timestamp),
      repeatCount: NonNegativeInt,
    }),
  ),
});
export type ChannelPost = typeof ChannelPost.Type;

/** Subscribe for complete snapshots of the environment's channel list. */
export const ChannelList = Schema.Array(Channel);
export type ChannelList = typeof ChannelList.Type;

/** Post to a slug, creating the feed on first use. */
export const ChannelPostInput = Schema.Struct({
  slug: ChannelSlug,
  ...postFields,
  body: Schema.optionalKey(ChannelBody),
  severity: Schema.optionalKey(ChannelSeverity),
});
export type ChannelPostInput = typeof ChannelPostInput.Type;

export const ChannelPostsInput = Schema.Struct({
  channelId: ChannelId,
  before: Schema.optionalKey(ChannelPostId),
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
    type: Schema.Literal("channel.mark-read"),
    channelId: ChannelId,
    postId: ChannelPostId,
  }),
  Schema.Struct({
    type: Schema.Literal("channel.set-muted"),
    channelId: ChannelId,
    muted: Schema.Boolean,
  }),
  Schema.Struct({
    type: Schema.Literal("channel.set-notify"),
    channelId: ChannelId,
    notify: Schema.Boolean,
  }),
  Schema.Struct({
    type: Schema.Literal("channel.alert-action"),
    channelId: ChannelId,
    postId: ChannelPostId,
    action: Schema.Literals(["read", "unread", "dismiss", "restore"]),
  }),
  Schema.Struct({
    type: Schema.Literal("channel.rename"),
    channelId: ChannelId,
    name: ChannelName,
  }),
  Schema.Struct({ type: Schema.Literal("channel.delete"), channelId: ChannelId }),
]);
export type ChannelDispatchInput = typeof ChannelDispatchInput.Type;

export class ChannelError extends Schema.TaggedError<ChannelError>()("ChannelError", {
  reason: Schema.Literals([
    "channel-not-found",
    "post-not-found",
    "built-in",
    "invalid-input",
    "storage",
  ]),
}) {
  override get message(): string {
    switch (this.reason) {
      case "channel-not-found":
        return "The channel no longer exists.";
      case "post-not-found":
        return "The post does not exist in this channel.";
      case "built-in":
        return "The built-in alerts channel cannot be deleted.";
      case "invalid-input":
        return "The channel input is invalid.";
      case "storage":
        return "The channel data could not be saved or read.";
    }
  }
}
