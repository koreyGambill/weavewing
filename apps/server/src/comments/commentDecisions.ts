import * as Schema from "effect/Schema";
import {
  COMMENTS_PER_THREAD_LIMIT,
  CommentId,
  commentNumber,
  type Comment,
  type CommentEntry,
  type OrchestrationV2AppThread,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2ServerCommand,
  type ThreadComments,
  isListedThreadLineage,
} from "@weave/contracts";

export type CommentCommand = Extract<
  OrchestrationV2ServerCommand,
  { readonly type: `comment.${string}` }
>;

/** Work the effect worker runs after the command commits. */
export type CommentEffectRequest = {
  readonly type: "comment.quick-answer" | "comment.check";
  readonly commentId: CommentId;
  /** The question or reply to answer. */
  readonly ordinal: number;
  readonly requested?: boolean;
};

export interface CommentDecision {
  readonly comments: ReadonlyArray<Comment>;
  readonly entries: ReadonlyArray<CommentEntry>;
  readonly effects: ReadonlyArray<CommentEffectRequest>;
}

/** A comment command the thread's state rejects; `reason` is shown to the user. */
export class CommentDecisionError extends Schema.TaggedError<CommentDecisionError>()(
  "CommentDecisionError",
  { reason: Schema.String },
) {
  override get message(): string {
    return this.reason;
  }
}

export const isCommentDecisionError = Schema.is(CommentDecisionError);

const NO_CHANGE: CommentDecision = { comments: [], entries: [], effects: [] };

/** The question or reply an answer at `ordinal` would answer: the newest one before it. */
export function latestAskedOrdinal(
  entries: ReadonlyArray<CommentEntry>,
): number {
  return entries.reduce(
    (latest, entry) =>
      entry.kind === "answer" ? latest : Math.max(latest, entry.ordinal),
    0,
  );
}

function nextCommentId(comments: ReadonlyArray<Comment>): CommentId {
  const highest = comments.reduce(
    (max, comment) => Math.max(max, commentNumber(comment.id)),
    0,
  );
  return CommentId.make(`C${highest + 1}`);
}

function entriesOf(
  state: ThreadComments,
  commentId: CommentId,
): ReadonlyArray<CommentEntry> {
  return state.entries.filter((entry) => entry.commentId === commentId);
}

function nextOrdinal(entries: ReadonlyArray<CommentEntry>): number {
  return entries.reduce((max, entry) => Math.max(max, entry.ordinal + 1), 0);
}

/** The model that gives quick answers; see the comment answer pool. */
export const COMMENT_QUICK_MODEL = "claude-haiku-5-5";

/** The quick answer for `answers`, reserved with the question so no later entry takes its ordinal. */
function pendingQuickAnswer(input: {
  readonly commentId: CommentId;
  readonly threadId: Comment["threadId"];
  readonly ordinal: number;
  readonly answers: number;
  readonly depth: CommentEntry["depth"];
  readonly now: string;
}): CommentEntry {
  return {
    commentId: input.commentId,
    threadId: input.threadId,
    ordinal: input.ordinal,
    kind: "answer",
    author: { kind: "quick", model: COMMENT_QUICK_MODEL },
    answers: input.answers,
    depth: input.depth,
    status: "streaming",
    text: "",
    timing: { requestedAt: input.now, firstTokenAt: null, completedAt: null },
    createdAt: input.now,
    updatedAt: input.now,
  };
}

const isCheckActive = (comment: Comment) =>
  comment.check.state === "queued" || comment.check.state === "running";

/**
 * Decides what a comment command changes. Pure: the caller loads the thread, its comments and,
 * for `comment.create`, the commented message.
 */
export function decideCommentCommand(input: {
  readonly command: CommentCommand;
  readonly thread: OrchestrationV2AppThread;
  readonly state: ThreadComments;
  readonly message: OrchestrationV2ConversationMessage | null;
  readonly now: string;
}): CommentDecision | CommentDecisionError {
  const { command, thread, state, now } = input;
  if (thread.deletedAt !== null)
    return new CommentDecisionError({ reason: "The thread was deleted." });

  if (command.type === "comment.create") {
    if (
      !isListedThreadLineage(thread.lineage) ||
      thread.lineage.comment !== undefined
    )
      return new CommentDecisionError({
        reason: "Comments are only available in a main thread.",
      });
    if (state.comments.length >= COMMENTS_PER_THREAD_LIMIT)
      return new CommentDecisionError({
        reason: `This thread has ${COMMENTS_PER_THREAD_LIMIT} comments, the most it can hold. Resolve one and ask again in a new thread.`,
      });
    const message = input.message;
    if (message === null || message.id !== command.anchor.messageId)
      return new CommentDecisionError({
        reason: "The commented message is not in this thread.",
      });
    if (message.streaming)
      return new CommentDecisionError({
        reason: "Wait for the message to finish before commenting on it.",
      });
    const id = nextCommentId(state.comments);
    const comment: Comment = {
      id,
      threadId: command.threadId,
      anchor: command.anchor,
      state: "open",
      check: { state: "queued", forkThreadId: null, updatedAt: now },
      note: null,
      revisedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    const question: CommentEntry = {
      commentId: id,
      threadId: command.threadId,
      ordinal: 0,
      kind: "question",
      author: { kind: "user" },
      depth: "short",
      status: "complete",
      text: command.text,
      createdAt: now,
      updatedAt: now,
    };
    return {
      comments: [comment],
      entries: [
        question,
        pendingQuickAnswer({
          commentId: id,
          threadId: command.threadId,
          ordinal: 1,
          answers: 0,
          depth: "short",
          now,
        }),
      ],
      effects: [
        { type: "comment.quick-answer", commentId: id, ordinal: 0 },
        { type: "comment.check", commentId: id, ordinal: 0 },
      ],
    };
  }

  const commentId =
    command.type === "comment.entry.write" ? command.entry.commentId : command.commentId;
  const comment = state.comments.find((candidate) => candidate.id === commentId);
  if (comment === undefined)
    return new CommentDecisionError({
      reason: `Comment ${commentId} is not in this thread.`,
    });
  const entries = entriesOf(state, comment.id);

  switch (command.type) {
    case "comment.reply": {
      const ordinal = nextOrdinal(entries);
      const reply: CommentEntry = {
        commentId: comment.id,
        threadId: comment.threadId,
        ordinal,
        kind: "reply",
        author: { kind: "user" },
        depth: command.depth,
        status: "complete",
        text: command.text,
        createdAt: now,
        updatedAt: now,
      };
      return {
        comments: [
          {
            ...comment,
            state: "open",
            check: { ...comment.check, state: "queued", updatedAt: now },
            updatedAt: now,
          },
        ],
        entries: [
          reply,
          pendingQuickAnswer({
            commentId: comment.id,
            threadId: comment.threadId,
            ordinal: ordinal + 1,
            answers: ordinal,
            depth: command.depth,
            now,
          }),
        ],
        effects: [
          { type: "comment.quick-answer", commentId: comment.id, ordinal },
          { type: "comment.check", commentId: comment.id, ordinal },
        ],
      };
    }
    case "comment.resolve": {
      if (comment.state === "resolved") return NO_CHANGE;
      const cancelQueued = comment.check.state === "queued";
      return {
        comments: [
          {
            ...comment,
            state: "resolved",
            check: cancelQueued
              ? {
                  ...comment.check,
                  state: "off",
                  reason: "Resolved before the check started.",
                  updatedAt: now,
                }
              : comment.check,
            updatedAt: now,
          },
        ],
        entries: [],
        effects: [],
      };
    }
    case "comment.reopen":
      return comment.state === "open"
        ? NO_CHANGE
        : {
            comments: [{ ...comment, state: "open", updatedAt: now }],
            entries: [],
            effects: [],
          };
    case "comment.check.retry":
    case "comment.pop-out": {
      if (isCheckActive(comment)) return NO_CHANGE;
      // Pop out opens the existing fork; only a comment without one needs a check to start it.
      if (
        command.type === "comment.pop-out" &&
        comment.check.forkThreadId !== null
      )
        return NO_CHANGE;
      const { reason: _reason, ...check } = comment.check;
      return {
        comments: [
          {
            ...comment,
            state: "open",
            check: { ...check, state: "queued", updatedAt: now },
            updatedAt: now,
          },
        ],
        entries: [],
        effects: [
          {
            type: "comment.check",
            commentId: comment.id,
            ordinal: latestAskedOrdinal(entries),
            requested: true,
          },
        ],
      };
    }
    case "comment.entry.write": {
      const existing = entries.find((entry) => entry.ordinal === command.entry.ordinal);
      if (
        existing?.kind !== "answer" ||
        existing.author.kind !== "quick" ||
        command.entry.kind !== "answer" ||
        command.entry.author.kind !== "quick"
      )
        return new CommentDecisionError({
          reason: "Only a reserved quick answer can be written.",
        });
      return {
        comments: [],
        entries: [{ ...command.entry, updatedAt: now }],
        effects: [],
      };
    }
    case "comment.check.update": {
      if (
        command.expectedStates !== undefined &&
        !command.expectedStates.includes(comment.check.state)
      )
        return NO_CHANGE;
      const { reason: _reason, ...check } = comment.check;
      return {
        comments: [
          {
            ...comment,
            check: {
              ...check,
              state: command.state,
              ...(command.forkThreadId === undefined
                ? {}
                : { forkThreadId: command.forkThreadId }),
              ...(command.reason === undefined
                ? {}
                : { reason: command.reason }),
              updatedAt: now,
            },
            updatedAt: now,
          },
        ],
        entries: [],
        effects: [],
      };
    }
    case "comment.verdict.record": {
      if (comment.check.forkThreadId !== command.forkThreadId)
        return new CommentDecisionError({
          reason: `Only the check started for comment ${comment.id} can answer it.`,
        });
      if (comment.check.state !== "running")
        return new CommentDecisionError({
          reason: `Comment ${comment.id} already has this check's verdict; answer once per turn.`,
        });
      const note =
        command.note === undefined
          ? comment.note
          : { text: command.note, updatedAt: now };
      if (command.verdict !== "revised") {
        return {
          comments: [
            {
              ...comment,
              note,
              check: {
                ...comment.check,
                state:
                  command.verdict === "confirmed" ? "confirmed" : "no-verdict",
                updatedAt: now,
              },
              updatedAt: now,
            },
          ],
          entries: [],
          effects: [],
        };
      }
      const answerText = command.answer?.trim() ?? "";
      if (answerText.length === 0)
        return new CommentDecisionError({
          reason: "A revised verdict needs the corrected answer.",
        });
      const asked = latestAskedOrdinal(entries);
      const previous = entries.findLast(
        (entry) => entry.kind === "answer" && entry.answers === asked,
      );
      const revised: CommentEntry = {
        commentId: comment.id,
        threadId: comment.threadId,
        ordinal: nextOrdinal(entries),
        kind: "answer",
        author: { kind: "check", threadId: command.forkThreadId },
        answers: asked,
        ...(previous === undefined ? {} : { supersedes: previous.ordinal }),
        depth:
          entries.find((entry) => entry.ordinal === asked)?.depth ?? "short",
        status: "complete",
        text: answerText,
        createdAt: now,
        updatedAt: now,
      };
      return {
        comments: [
          {
            ...comment,
            note,
            revisedAt: now,
            check: { ...comment.check, state: "revised", updatedAt: now },
            updatedAt: now,
          },
        ],
        entries: [revised],
        effects: [],
      };
    }
  }
}
