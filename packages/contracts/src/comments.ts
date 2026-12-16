import * as Schema from "effect/Schema";

import { SideChatAnchor } from "./assistantCitations.ts";
import {
  IsoDateTime,
  MessageId,
  NonNegativeInt,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";

/** A thread allocates comment ids in order: `C1`, `C2`, ... The UI shows `C8` as `#8`. */
export const CommentId = TrimmedNonEmptyString.check(Schema.isPattern(/^C[1-9]\d{0,5}$/)).pipe(
  Schema.brand("CommentId"),
);
export type CommentId = typeof CommentId.Type;

export const COMMENT_TEXT_MAX_LENGTH = 4_000;
const COMMENT_ANSWER_MAX_LENGTH = 32_000;
const COMMENT_NOTE_MAX_LENGTH = 4_000;
/** A thread holds at most this many comments; the next create is rejected. */
export const COMMENTS_PER_THREAD_LIMIT = 500;

export const CommentText = TrimmedNonEmptyString.check(Schema.isMaxLength(COMMENT_TEXT_MAX_LENGTH));

/** A text-quote anchor in a completed message, resolved on render like a citation. */
export const MessageCommentAnchor = Schema.Struct({
  kind: Schema.Literal("message"),
  ...SideChatAnchor.fields,
}).check(Schema.makeFilter((anchor) => anchor.end > anchor.start && anchor.text.trim().length > 0));
export type MessageCommentAnchor = typeof MessageCommentAnchor.Type;

/**
 * Where the background check is. `queued` waits for a free slot, `off` means no check runs
 * until the user asks (checks off, on request, or past the daily cap).
 */
export const CommentCheckState = Schema.Literals([
  "queued",
  "running",
  "confirmed",
  "revised",
  "no-verdict",
  "failed",
  "off",
]);
export type CommentCheckState = typeof CommentCheckState.Type;

export const CommentCheck = Schema.Struct({
  state: CommentCheckState,
  /** The hidden fork that checks this comment; replies continue it. */
  forkThreadId: Schema.NullOr(ThreadId),
  /** Why the check is off or failed, in words the card can show. */
  reason: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(400))),
  /** The question or reply the queued, running or last check covers. */
  ordinal: Schema.optionalKey(NonNegativeInt),
  /**
   * The fork message that started the running check. Only a verdict from that turn, or that
   * turn's end, settles it; a late answer from an earlier turn is refused.
   */
  messageId: Schema.optionalKey(MessageId),
  /** A reply or request that waits for the running check to end. */
  next: Schema.optionalKey(Schema.Struct({ ordinal: NonNegativeInt, requested: Schema.Boolean })),
  /** The person asked for this check (Retry or Pop out), so it runs even when checks run on request. */
  requested: Schema.optionalKey(Schema.Boolean),
  /** The newest comment change the fork has read; its next turn reads what changed after. */
  readThrough: Schema.optionalKey(IsoDateTime),
  /** The running check waits for the person to approve a tool call. */
  waiting: Schema.optionalKey(Schema.Boolean),
  updatedAt: IsoDateTime,
});
export type CommentCheck = typeof CommentCheck.Type;

/** What the check learned beyond its answer; later checks read it in the ledger. */
export const CommentNote = Schema.Struct({
  text: TrimmedNonEmptyString.check(Schema.isMaxLength(COMMENT_NOTE_MAX_LENGTH)),
  updatedAt: IsoDateTime,
});
export type CommentNote = typeof CommentNote.Type;

export const Comment = Schema.Struct({
  id: CommentId,
  /** The thread that owns the comment: the thread of the commented message. */
  threadId: ThreadId,
  anchor: MessageCommentAnchor,
  state: Schema.Literals(["open", "resolved"]),
  check: CommentCheck,
  note: Schema.NullOr(CommentNote),
  /** When a check last replaced an answer; drives the Updated marker and notice. */
  revisedAt: Schema.NullOr(IsoDateTime),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type Comment = typeof Comment.Type;

export const CommentEntryAuthor = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("user") }),
  Schema.Struct({ kind: Schema.Literal("quick"), model: TrimmedNonEmptyString }),
  Schema.Struct({ kind: Schema.Literal("check"), threadId: ThreadId }),
]);
export type CommentEntryAuthor = typeof CommentEntryAuthor.Type;

export const CommentEntryTiming = Schema.Struct({
  requestedAt: IsoDateTime,
  firstTokenAt: Schema.NullOr(IsoDateTime),
  completedAt: Schema.NullOr(IsoDateTime),
});
export type CommentEntryTiming = typeof CommentEntryTiming.Type;

/** One question, reply or answer in a comment. Ordinal 0 is the question. */
export const CommentEntry = Schema.Struct({
  commentId: CommentId,
  /** The owner thread, so a client can route the entry without its comment. */
  threadId: ThreadId,
  ordinal: NonNegativeInt,
  /** A note is what a check learned beyond its answer; every note is kept for later checks. */
  kind: Schema.Literals(["question", "reply", "answer", "note"]),
  author: CommentEntryAuthor,
  /** For an answer, the ordinal of the question or reply it answers. */
  answers: Schema.optionalKey(NonNegativeInt),
  /** A revised answer names the answer it replaces. */
  supersedes: Schema.optionalKey(NonNegativeInt),
  /** `deep` lifts the length limit (Go deeper). */
  depth: Schema.Literals(["short", "deep"]),
  status: Schema.Literals(["streaming", "complete", "failed"]),
  text: Schema.String.check(Schema.isMaxLength(COMMENT_ANSWER_MAX_LENGTH)),
  timing: Schema.optionalKey(CommentEntryTiming),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type CommentEntry = typeof CommentEntry.Type;

/** A thread's comments with their entries, oldest first. */
export const ThreadComments = Schema.Struct({
  comments: Schema.Array(Comment),
  entries: Schema.Array(CommentEntry),
});
export type ThreadComments = typeof ThreadComments.Type;

export const CommentChecksMode = Schema.Literals(["always", "on-request", "off"]);
export type CommentChecksMode = typeof CommentChecksMode.Type;

export const COMMENT_ANSWER_POOL_MAX = 5;
/** A comment takes at most this many replies; each starts a quick answer and a check. */
export const COMMENT_REPLIES_PER_COMMENT_LIMIT = 50;
export const CommentAnswerPoolSize = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: COMMENT_ANSWER_POOL_MAX }),
);

/** The number in `C8`, for ordering and display. */
export function commentNumber(id: CommentId): number {
  return Number(id.slice(1));
}

/** Adds or replaces a comment, keeping creation order. */
export function upsertThreadComment(
  current: ThreadComments | undefined,
  comment: Comment,
): ThreadComments {
  const comments = current?.comments ?? [];
  const index = comments.findIndex((candidate) => candidate.id === comment.id);
  return {
    comments:
      index === -1
        ? [...comments, comment]
        : comments.map((candidate, at) => (at === index ? comment : candidate)),
    entries: current?.entries ?? [],
  };
}

/** Adds or replaces an entry by comment and ordinal, keeping arrival order. */
export function upsertThreadCommentEntry(
  current: ThreadComments | undefined,
  entry: CommentEntry,
): ThreadComments {
  const entries = current?.entries ?? [];
  const index = entries.findIndex(
    (candidate) => candidate.commentId === entry.commentId && candidate.ordinal === entry.ordinal,
  );
  return {
    comments: current?.comments ?? [],
    entries:
      index === -1
        ? [...entries, entry]
        : entries.map((candidate, at) => (at === index ? entry : candidate)),
  };
}
