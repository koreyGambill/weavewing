import * as Schema from "effect/Schema";
import { citedThreadQuestion, SideChatAnchor } from "./assistantCitations.ts";
import { IsoDateTime, MessageId, ThreadId } from "./baseSchemas.ts";

export const MESSAGE_FOLLOW_UP_EXCERPT_MAX_LENGTH = 200;
export const MESSAGE_BOOKMARK_NOTE_MAX_LENGTH = 4000;

/**
 * A bookmark: a whole message, or a passage of one, the user marked to come back to. A to-do
 * bookmark also has an open or done state. Personal: never shown to agents. Servers without the
 * `messageBookmarks` capability send only whole user message to-dos, without `id`, `role`,
 * `anchor`, `todo` or `messageCreatedAt`.
 */
export const MessageFollowUp = Schema.Struct({
  id: Schema.optional(Schema.String),
  threadId: ThreadId,
  threadTitle: Schema.String,
  messageId: MessageId,
  /** Absent means a user message. */
  role: Schema.optional(Schema.Literals(["user", "assistant"])),
  /** Absent means the whole message. */
  anchor: Schema.optional(SideChatAnchor),
  messageCreatedAt: Schema.optional(IsoDateTime),
  /** Absent means a to-do, as every follow-up was. */
  todo: Schema.optional(Schema.Boolean),
  excerpt: Schema.String,
  flaggedAt: IsoDateTime,
  /** The user's own note; absent means none. */
  note: Schema.optional(Schema.String),
  /** When the server raises a reminder for this bookmark; absent means none is set. */
  remindAt: Schema.optional(IsoDateTime),
  /** Always null for a bookmark that is not a to-do. */
  doneAt: Schema.NullOr(IsoDateTime),
  /** What it marks no longer exists, so there is nothing to go to; it can still be removed. */
  sourceGone: Schema.optional(Schema.Literal(true)),
});
export type MessageFollowUp = typeof MessageFollowUp.Type;

/** What a bookmark marks: a message, or something without one that `messageId` names instead. */
export type MarkSource =
  | { readonly kind: "message" }
  | { readonly kind: "channel-post"; readonly channelId: string; readonly postId: number }
  | { readonly kind: "question"; readonly questionId: string };

/** Reads the name `threadQuestionCitationSource` gave a question; anything else is a message. */
export function markSource(messageId: string): MarkSource {
  const post = /^channel-post:([^:]+):(\d+)$/.exec(messageId);
  if (post) return { kind: "channel-post", channelId: post[1]!, postId: Number(post[2]) };
  const questionId = citedThreadQuestion(messageId);
  return questionId === null ? { kind: "message" } : { kind: "question", questionId };
}

const MARKED_CHANNEL = "channel:";
/**
 * What a mark on a channel's post holds instead of a thread and a message. No thread has such an
 * ID, so ask `markedChannel` before taking a mark's `threadId` for one.
 */
export const channelPostMark = (channelId: string, postId: number) => ({
  threadId: ThreadId.make(`${MARKED_CHANNEL}${channelId}`),
  messageId: MessageId.make(`channel-post:${channelId}:${postId}`),
});
/** The channel whose post is marked, or null where the mark belongs to a thread. */
export const markedChannel = (threadId: string): string | null =>
  threadId.startsWith(MARKED_CHANNEL) ? threadId.slice(MARKED_CHANNEL.length) : null;

/**
 * With `bookmarks`, every bookmark: one thread's, or every thread's. Without it, what clients
 * before bookmarks expect: whole user-message to-dos, a thread's open and done ones, or every
 * thread's open ones.
 */
export const MessageFollowUpListInput = Schema.Struct({
  threadId: Schema.optional(ThreadId),
  bookmarks: Schema.optional(Schema.Literal(true)),
  /**
   * The kinds of `MarkSource` besides messages that the client can lead to; others are left out.
   * Any string, so a newer client can name a kind an older server does not have.
   */
  sources: Schema.optional(Schema.Array(Schema.String)),
});
export type MessageFollowUpListInput = typeof MessageFollowUpListInput.Type;

/**
 * A request with none of `bookmarkId`, `anchor` and `todo` comes from a client before bookmarks:
 * it acts only on its message's whole user-message to-do, and `flag` makes one.
 */
export const MessageFollowUpUpdateInput = Schema.Struct({
  threadId: ThreadId,
  messageId: MessageId,
  action: Schema.Literals(["flag", "unflag", "done", "reopen", "todo", "untodo", "note", "remind"]),
  /** With `flag`, whether the new bookmark is a to-do. Absent means a to-do, as follow-ups were. */
  todo: Schema.optional(Schema.Boolean),
  /** Targets one bookmark; absent targets the message's whole-message bookmark. */
  bookmarkId: Schema.optional(Schema.String),
  /** With `flag`, bookmarks this passage of the message instead of all of it. */
  anchor: Schema.optional(SideChatAnchor),
  /** With `note`, the bookmark's new note; blank or absent removes it. */
  note: Schema.optional(Schema.String.check(Schema.isMaxLength(MESSAGE_BOOKMARK_NOTE_MAX_LENGTH))),
  /** With `remind`, when the reminder is due; absent cancels it. */
  remindAt: Schema.optional(IsoDateTime.check(Schema.isMaxLength(64))),
});
export type MessageFollowUpUpdateInput = typeof MessageFollowUpUpdateInput.Type;

export class MessageFollowUpError extends Schema.TaggedError<MessageFollowUpError>()(
  "MessageFollowUpError",
  {
    code: Schema.Literals(["not_found", "storage", "invalid_reminder"]),
    message: Schema.String,
  },
) {}
