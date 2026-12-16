import * as Schema from "effect/Schema";
import {
  COMMENTS_PER_THREAD_LIMIT,
  COMMENT_REPLIES_PER_COMMENT_LIMIT,
  CommentId,
  commentNumber,
  type Comment,
  type CommentEntry,
  type MessageId,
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
export function latestAskedOrdinal(entries: ReadonlyArray<CommentEntry>): number {
  return entries.reduce(
    (latest, entry) =>
      entry.kind === "question" || entry.kind === "reply"
        ? Math.max(latest, entry.ordinal)
        : latest,
    0,
  );
}

function nextCommentId(comments: ReadonlyArray<Comment>): CommentId {
  const highest = comments.reduce((max, comment) => Math.max(max, commentNumber(comment.id)), 0);
  return CommentId.make(`C${highest + 1}`);
}

function entriesOf(state: ThreadComments, commentId: CommentId): ReadonlyArray<CommentEntry> {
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
 * The check turn a `comment_answer` call comes from: the fork's running run, when the calling
 * provider session runs it and it is the turn the check claimed. A provider session runs one turn
 * at a time, so this names the caller's own turn rather than guessing from the fork's runs.
 */
export function verdictTurn(input: {
  readonly comment: Comment;
  readonly callerProviderSessionId: string;
  readonly run: { readonly userMessageId: MessageId | null } | undefined;
  readonly runProviderSessionId: string | null | undefined;
}): { readonly messageId: MessageId; readonly ordinal: number } | null {
  const { check } = input.comment;
  if (
    input.run === undefined ||
    input.runProviderSessionId !== input.callerProviderSessionId ||
    input.run.userMessageId === null ||
    input.run.userMessageId !== check.messageId ||
    check.ordinal === undefined
  )
    return null;
  return { messageId: input.run.userMessageId, ordinal: check.ordinal };
}

/**
 * A check's turn holds a slot until its run ends, even after it gave its verdict, because the
 * provider turn keeps running until then.
 */
export const holdsCheckSlot = (comment: Comment): boolean =>
  comment.check.state === "running" || comment.check.messageId !== undefined;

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
    if (!isListedThreadLineage(thread.lineage) || thread.lineage.comment !== undefined)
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
      check: { state: "queued", forkThreadId: null, ordinal: 0, updatedAt: now },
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

  // A check's turn ended: a reply or request that waited for it is checked next.
  const afterRun = (
    check: Comment["check"],
  ): {
    readonly check: Comment["check"];
    readonly effects: ReadonlyArray<CommentEffectRequest>;
  } => {
    const { messageId: _messageId, waiting: _waiting, next, ...ended } = check;
    if (next === undefined || comment.state === "resolved") return { check: ended, effects: [] };
    const { reason: _reason, requested: _requested, ...queued } = ended;
    return {
      check: {
        ...queued,
        state: "queued",
        ordinal: next.ordinal,
        ...(next.requested ? { requested: true } : {}),
        updatedAt: now,
      },
      effects: [
        {
          type: "comment.check",
          commentId: comment.id,
          ordinal: next.ordinal,
        },
      ],
    };
  };
  const queuedCheck = (ordinal: number, requested: boolean): Comment["check"] => {
    const {
      reason: _reason,
      requested: _requested,
      waiting: _waiting,
      next: _next,
      ...rest
    } = comment.check;
    return {
      ...rest,
      state: "queued",
      ordinal,
      ...(requested ? { requested: true } : {}),
      updatedAt: now,
    };
  };

  switch (command.type) {
    case "comment.reply": {
      const replies = entries.filter((entry) => entry.kind === "reply").length;
      if (replies >= COMMENT_REPLIES_PER_COMMENT_LIMIT)
        return new CommentDecisionError({
          reason: `Comment #${commentNumber(comment.id)} has ${COMMENT_REPLIES_PER_COMMENT_LIMIT} replies, the most it takes. Ask again in a new comment.`,
        });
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
      // A check whose turn is still running keeps its slot and claim; the reply is checked when
      // that turn ends.
      const running = comment.check.messageId !== undefined;
      return {
        comments: [
          {
            ...comment,
            state: "open",
            check: running
              ? { ...comment.check, next: { ordinal, requested: false }, updatedAt: now }
              : queuedCheck(ordinal, false),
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
          ...(running ? [] : [{ type: "comment.check" as const, commentId: comment.id, ordinal }]),
        ],
      };
    }
    case "comment.resolve": {
      if (comment.state === "resolved") return NO_CHANGE;
      const { next: _next, ...withoutNext } = comment.check;
      return {
        comments: [
          {
            ...comment,
            state: "resolved",
            check:
              comment.check.state === "queued"
                ? {
                    ...withoutNext,
                    state: "off",
                    reason: "Resolved before the check started.",
                    updatedAt: now,
                  }
                : withoutNext,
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
      if (command.type === "comment.pop-out" && comment.check.forkThreadId !== null)
        return NO_CHANGE;
      const ordinal = latestAskedOrdinal(entries);
      if (comment.check.messageId !== undefined)
        return {
          comments: [
            {
              ...comment,
              state: "open",
              check: { ...comment.check, next: { ordinal, requested: true }, updatedAt: now },
              updatedAt: now,
            },
          ],
          entries: [],
          effects: [],
        };
      return {
        comments: [
          { ...comment, state: "open", check: queuedCheck(ordinal, true), updatedAt: now },
        ],
        entries: [],
        effects: [{ type: "comment.check", commentId: comment.id, ordinal }],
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
      const {
        reason: _reason,
        messageId: _messageId,
        waiting: _waiting,
        requested: _requested,
        next: _next,
        ...check
      } = comment.check;
      return {
        comments: [
          {
            ...comment,
            check: {
              ...check,
              state: command.state,
              ...(command.reason === undefined ? {} : { reason: command.reason }),
              updatedAt: now,
            },
            updatedAt: now,
          },
        ],
        entries: [],
        effects: [],
      };
    }
    case "comment.check.start": {
      // A check stored without an ordinal checks the newest question.
      const queuedFor = comment.check.ordinal ?? latestAskedOrdinal(entries);
      if (comment.check.state !== "queued" || queuedFor !== command.ordinal) return NO_CHANGE;
      const { reason: _reason, waiting: _waiting, ...check } = comment.check;
      return {
        comments: [
          {
            ...comment,
            check: {
              ...check,
              state: "running",
              ordinal: command.ordinal,
              forkThreadId: command.forkThreadId,
              messageId: command.messageId,
              readThrough: command.readThrough,
              updatedAt: now,
            },
            updatedAt: now,
          },
        ],
        entries: [],
        effects: [],
      };
    }
    case "comment.check.settle": {
      if (comment.check.messageId !== command.messageId) return NO_CHANGE;
      if (command.outcome === "waiting" || command.outcome === "resumed") {
        if (comment.check.state !== "running") return NO_CHANGE;
        const { waiting: _waiting, ...check } = comment.check;
        return {
          comments: [
            {
              ...comment,
              check: {
                ...check,
                ...(command.outcome === "waiting" ? { waiting: true } : {}),
                updatedAt: now,
              },
              updatedAt: now,
            },
          ],
          entries: [],
          effects: [],
        };
      }
      // A turn that already gave its verdict keeps it however the run ends.
      const after = afterRun(
        comment.check.state === "running"
          ? {
              ...comment.check,
              state: command.outcome,
              ...(command.outcome === "failed"
                ? { reason: "The check stopped before it finished." }
                : {}),
              updatedAt: now,
            }
          : { ...comment.check, updatedAt: now },
      );
      return {
        comments: [{ ...comment, check: after.check, updatedAt: now }],
        entries: [],
        effects: after.effects,
      };
    }
    case "comment.verdict.record": {
      if (comment.check.forkThreadId !== command.forkThreadId)
        return new CommentDecisionError({
          reason: `Only the check started for comment ${comment.id} can answer it.`,
        });
      if (
        comment.check.state !== "running" ||
        comment.check.messageId !== command.messageId ||
        comment.check.ordinal !== command.ordinal
      )
        return new CommentDecisionError({
          reason: `This turn is not checking comment ${comment.id} right now; its verdict was already recorded or a newer check replaced it.`,
        });
      const asked = command.ordinal;
      const noteText = command.note?.trim() ?? "";
      const added: Array<CommentEntry> = [];
      let ordinal = nextOrdinal(entries);
      const answerText = command.answer?.trim() ?? "";
      if (command.verdict === "revised") {
        if (answerText.length === 0)
          return new CommentDecisionError({
            reason: "A revised verdict needs the corrected answer.",
          });
        const previous = entries.findLast(
          (entry) => entry.kind === "answer" && entry.answers === asked,
        );
        added.push({
          commentId: comment.id,
          threadId: comment.threadId,
          ordinal: ordinal++,
          kind: "answer",
          author: { kind: "check", threadId: command.forkThreadId },
          answers: asked,
          ...(previous === undefined ? {} : { supersedes: previous.ordinal }),
          depth: entries.find((entry) => entry.ordinal === asked)?.depth ?? "short",
          status: "complete",
          text: answerText,
          createdAt: now,
          updatedAt: now,
        });
      }
      if (noteText !== "")
        added.push({
          commentId: comment.id,
          threadId: comment.threadId,
          ordinal: ordinal++,
          kind: "note",
          author: { kind: "check", threadId: command.forkThreadId },
          answers: asked,
          depth: "short",
          status: "complete",
          text: noteText,
          createdAt: now,
          updatedAt: now,
        });
      // The turn keeps its claim until its run ends, which settles the check.
      const { waiting: _waiting, ...claimed } = comment.check;
      return {
        comments: [
          {
            ...comment,
            note: noteText === "" ? comment.note : { text: noteText, updatedAt: now },
            ...(command.verdict === "revised" ? { revisedAt: now } : {}),
            check: {
              ...claimed,
              state:
                command.verdict === "confirmed"
                  ? "confirmed"
                  : command.verdict === "revised"
                    ? "revised"
                    : "no-verdict",
              updatedAt: now,
            },
            updatedAt: now,
          },
        ],
        entries: added,
        effects: [],
      };
    }
  }
}
