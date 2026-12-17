import * as Schema from "effect/Schema";

import { SideChatAnchor } from "./assistantCitations.ts";
import {
  IsoDateTime,
  MessageId,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  RunId,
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

/** Where a diff comment was made: a pull request at one head, or a thread's own diff panel. */
export const DiffCommentTarget = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("pullRequest"),
    projectId: ProjectId,
    host: Schema.optionalKey(TrimmedNonEmptyString),
    repository: TrimmedNonEmptyString,
    number: PositiveInt,
    /** The head the lines were selected on; newer heads place the comment by its text. */
    headSha: TrimmedNonEmptyString,
  }),
  Schema.Struct({
    type: Schema.Literal("workspace"),
    /** The diff panel's scope, such as `turn:<run>` or `branch`, for the reader's context. */
    scope: TrimmedNonEmptyString.check(Schema.isMaxLength(300)),
  }),
]);
export type DiffCommentTarget = typeof DiffCommentTarget.Type;

export const DIFF_COMMENT_LINES_MAX_LENGTH = 8_000;
export const DIFF_COMMENT_CONTEXT_MAX_LENGTH = 1_000;
/** Lines of context kept on each side of a diff comment's selection. */
export const DIFF_COMMENT_CONTEXT_LINES = 3;

/**
 * Lines of one side of a file in a diff, with up to three lines of context on each side, so the
 * comment can be placed again on a newer revision.
 */
export const DiffCommentAnchor = Schema.Struct({
  kind: Schema.Literal("diff"),
  target: DiffCommentTarget,
  path: TrimmedNonEmptyString.check(Schema.isMaxLength(1_000)),
  /** `new` for added and unchanged lines, `old` for deleted ones. */
  side: Schema.Literals(["new", "old"]),
  start: PositiveInt,
  end: PositiveInt,
  lines: Schema.String.check(Schema.isMaxLength(DIFF_COMMENT_LINES_MAX_LENGTH)),
  before: Schema.String.check(Schema.isMaxLength(DIFF_COMMENT_CONTEXT_MAX_LENGTH)),
  after: Schema.String.check(Schema.isMaxLength(DIFF_COMMENT_CONTEXT_MAX_LENGTH)),
  /**
   * Whether `lines` was cut short to fit when the anchor was stored; a clipped selection matches
   * on the part it kept. Anchors stored before this was recorded lack it and match only in full.
   */
  clipped: Schema.optional(Schema.Boolean),
  /**
   * `agent` when an agent supplied `lines` and nothing read them from the file. They are never a
   * clipped excerpt, so they place only where every line matches, and are shown as the agent's
   * quote rather than as the code.
   */
  linesFrom: Schema.optional(Schema.Literal("agent")),
}).check(Schema.makeFilter((anchor) => anchor.end >= anchor.start));
export type DiffCommentAnchor = typeof DiffCommentAnchor.Type;

export const CommentAnchor = Schema.Union([MessageCommentAnchor, DiffCommentAnchor]);
export type CommentAnchor = typeof CommentAnchor.Type;

/** Who asked: the person, or an agent through `comment_post`. */
export const CommentAuthor = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("user") }),
  Schema.Struct({ kind: Schema.Literal("agent"), threadId: ThreadId, runId: RunId }),
]);
export type CommentAuthor = typeof CommentAuthor.Type;

/** A thread allocates base ids in order: `B1` is the first rebuild. */
export const CommentBaseId = TrimmedNonEmptyString.check(Schema.isPattern(/^B[1-9]\d{0,5}$/)).pipe(
  Schema.brand("CommentBaseId"),
);
export type CommentBaseId = typeof CommentBaseId.Type;

/** A rebuild folded a comment's entries through `through` into base `baseId`'s digest. */
export const CommentAbsorption = Schema.Struct({
  baseId: CommentBaseId,
  through: NonNegativeInt,
});
export type CommentAbsorption = typeof CommentAbsorption.Type;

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
  /** The thread that owns the comment: the commented message's thread, or the one showing the diff. */
  threadId: ThreadId,
  anchor: CommentAnchor,
  /** Absent on comments saved before agents could post; those are the person's. */
  author: Schema.optionalKey(CommentAuthor),
  /** The rebuild that absorbed the comment's entries; later entries stay in the ledger. */
  absorbed: Schema.optionalKey(CommentAbsorption),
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
  Schema.Struct({ kind: Schema.Literal("agent"), threadId: ThreadId }),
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

export const COMMENT_DIGEST_MAX_LENGTH = 6_000;

/** A comment in a rebuild's frozen set, with the newest entry the rebuild covers. */
export const CommentAbsorbing = Schema.Struct({ commentId: CommentId, through: NonNegativeInt });
export type CommentAbsorbing = typeof CommentAbsorbing.Type;

/**
 * A pull request guide a rebuild was shown, so its edits apply only to the head they were
 * written against.
 */
export const CommentBaseGuide = Schema.Struct({
  host: TrimmedNonEmptyString,
  repository: TrimmedNonEmptyString,
  number: PositiveInt,
  headSha: TrimmedNonEmptyString,
});
export type CommentBaseGuide = typeof CommentBaseGuide.Type;

/**
 * What a rebuild learned from a set of comments. `B1` is the first rebuild; a thread with no
 * ready base has an empty digest. While `rebuilding`, `absorbing` is the frozen set the rebuild
 * must account for exactly.
 */
export const CommentBase = Schema.Struct({
  id: CommentBaseId,
  threadId: ThreadId,
  status: Schema.Literals(["rebuilding", "ready", "failed"]),
  digest: Schema.String.check(Schema.isMaxLength(COMMENT_DIGEST_MAX_LENGTH)),
  absorbing: Schema.Array(CommentAbsorbing),
  /** The hidden fork that runs the rebuild. */
  forkThreadId: Schema.NullOr(ThreadId),
  /** The fork message whose turn may complete the rebuild; only that turn's call counts. */
  messageId: Schema.optionalKey(MessageId),
  guides: Schema.Array(CommentBaseGuide),
  attempts: NonNegativeInt,
  reason: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(400))),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type CommentBase = typeof CommentBase.Type;

/** A thread's comments with their entries, oldest first. */
export const ThreadComments = Schema.Struct({
  comments: Schema.Array(Comment),
  entries: Schema.Array(CommentEntry),
  /** Absent from servers that predate rebuilds. */
  bases: Schema.optionalKey(Schema.Array(CommentBase)),
});
export type ThreadComments = typeof ThreadComments.Type;

export const COMMENT_POSTS_PER_RUN_LIMIT = 5;
/** Checked comments that start a rebuild; a setting picks within these bounds. */
export const CommentRebuildAfter = Schema.Int.check(Schema.isBetween({ minimum: 5, maximum: 10 }));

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
    ...current,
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
    ...current,
    comments: current?.comments ?? [],
    entries:
      index === -1
        ? [...entries, entry]
        : entries.map((candidate, at) => (at === index ? entry : candidate)),
  };
}

/** Adds or replaces a base by id, keeping creation order. */
export function upsertThreadCommentBase(
  current: ThreadComments | undefined,
  base: CommentBase,
): ThreadComments {
  const bases = current?.bases ?? [];
  const index = bases.findIndex((candidate) => candidate.id === base.id);
  return {
    comments: current?.comments ?? [],
    entries: current?.entries ?? [],
    bases:
      index === -1
        ? [...bases, base]
        : bases.map((candidate, at) => (at === index ? base : candidate)),
  };
}

/** The number in `B3`. */
export function commentBaseNumber(id: CommentBaseId): number {
  return Number(id.slice(1));
}

/** The newest base a rebuild finished, whose digest later answers and checks read. */
export function currentCommentBase(
  bases: ReadonlyArray<CommentBase> | undefined,
): CommentBase | null {
  return (bases ?? []).reduce<CommentBase | null>(
    (latest, base) =>
      base.status === "ready" &&
      (latest === null || commentBaseNumber(base.id) > commentBaseNumber(latest.id))
        ? base
        : latest,
    null,
  );
}

/** The author of a comment; comments saved before agents could post are the person's. */
export const commentAuthor = (comment: Comment): CommentAuthor =>
  comment.author ?? { kind: "user" };

/**
 * The event a comment travels under. Clients from before diff comments decode `comment.updated`
 * with message anchors only, so a diff comment and its entries use names they skip.
 */
export const commentEventType = (anchor: Pick<CommentAnchor, "kind">) =>
  anchor.kind === "diff" ? ("diff-comment.updated" as const) : ("comment.updated" as const);

export const commentEntryEventType = (anchor: Pick<CommentAnchor, "kind">) =>
  anchor.kind === "diff"
    ? ("diff-comment-entry.updated" as const)
    : ("comment-entry.updated" as const);

/** Splits a thread's comments into the message comments and the diff comments. */
export function splitThreadComments(all: ThreadComments): {
  readonly comments: ThreadComments;
  readonly diffComments: ThreadComments;
} {
  const diffIds = new Set<string>(
    all.comments.filter((comment) => comment.anchor.kind === "diff").map((comment) => comment.id),
  );
  return {
    comments: {
      comments: all.comments.filter((comment) => !diffIds.has(comment.id)),
      entries: all.entries.filter((entry) => !diffIds.has(entry.commentId)),
      ...(all.bases === undefined ? {} : { bases: all.bases }),
    },
    diffComments: {
      comments: all.comments.filter((comment) => diffIds.has(comment.id)),
      entries: all.entries.filter((entry) => diffIds.has(entry.commentId)),
    },
  };
}

/** A thread's message and diff comments together, as the server stores them. */
export function mergeThreadComments(
  comments: ThreadComments | undefined,
  diffComments: ThreadComments | undefined,
): ThreadComments | undefined {
  if (diffComments === undefined || diffComments.comments.length === 0) return comments;
  return {
    comments: [...(comments?.comments ?? []), ...diffComments.comments].sort(
      (left, right) => commentNumber(left.id) - commentNumber(right.id),
    ),
    entries: [...(comments?.entries ?? []), ...diffComments.entries],
    ...(comments?.bases === undefined ? {} : { bases: comments.bases }),
  };
}
