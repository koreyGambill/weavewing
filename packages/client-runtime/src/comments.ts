import {
  commentNumber,
  type Comment,
  type CommentEntry,
  type MessageId,
  type ThreadComments,
} from "@weave/contracts";

/** Answers longer than this are clipped behind "more" in a card. */
export const COMMENT_ANSWER_CLIP_CHARS = 400;

export interface CommentExchange {
  /** The question or reply. */
  readonly asked: CommentEntry;
  /** The answer the person sees: the revised one when a check replaced it. */
  readonly answer: CommentEntry | null;
  /** The answer a revision replaced, shown folded under "Earlier answer". */
  readonly earlier: CommentEntry | null;
}

export interface CommentView {
  readonly comment: Comment;
  /** The number the UI shows, `#8` for `C8`. */
  readonly number: number;
  readonly exchanges: ReadonlyArray<CommentExchange>;
}

/** What the card says about the background check, and whether Retry or Check is offered. */
export interface CommentCheckStatus {
  readonly label: string;
  readonly tone: "pending" | "confirmed" | "revised" | "attention" | "muted";
  /** Retry a failed check, check one that is off, or open a check waiting for an approval. */
  readonly action: "retry" | "check" | "open" | null;
}

export function commentCheckStatus(comment: Comment): CommentCheckStatus {
  switch (comment.check.state) {
    case "queued":
      return { label: "Waiting to check the code", tone: "pending", action: null };
    case "running":
      return comment.check.waiting === true
        ? { label: "The check is waiting for your approval", tone: "attention", action: "open" }
        : { label: "Checking the code", tone: "pending", action: null };
    case "confirmed":
      return { label: "Checked against the code", tone: "confirmed", action: null };
    case "revised":
      return { label: "Revised after checking the code", tone: "revised", action: null };
    case "no-verdict":
      return { label: "The check gave no verdict", tone: "attention", action: "retry" };
    case "failed":
      return {
        label: comment.check.reason ?? "The check didn't finish",
        tone: "attention",
        action: "retry",
      };
    case "off":
      return {
        label: comment.check.reason ?? "Not checked",
        tone: "muted",
        action: comment.state === "open" ? "check" : null,
      };
  }
}

/** Groups a comment's entries into question-and-answer exchanges, oldest first. */
export function commentExchanges(
  entries: ReadonlyArray<CommentEntry>,
): ReadonlyArray<CommentExchange> {
  const ordered = [...entries].sort((left, right) => left.ordinal - right.ordinal);
  return ordered
    .filter((entry) => entry.kind === "question" || entry.kind === "reply")
    .map((asked) => {
      const answers = ordered.filter(
        (entry) => entry.kind === "answer" && entry.answers === asked.ordinal,
      );
      const superseded = new Set(
        answers.flatMap((entry) => (entry.supersedes === undefined ? [] : [entry.supersedes])),
      );
      const current = answers.findLast((entry) => !superseded.has(entry.ordinal)) ?? null;
      const earlier =
        current?.supersedes === undefined
          ? null
          : (answers.find((entry) => entry.ordinal === current.supersedes) ?? null);
      return { asked, answer: current, earlier };
    });
}

export function threadCommentViews(
  comments: ThreadComments | undefined,
): ReadonlyArray<CommentView> {
  if (comments === undefined) return [];
  return comments.comments.map((comment) => ({
    comment,
    number: commentNumber(comment.id),
    exchanges: commentExchanges(comments.entries.filter((entry) => entry.commentId === comment.id)),
  }));
}

export function messageCommentViews(
  views: ReadonlyArray<CommentView>,
  messageId: MessageId,
): ReadonlyArray<CommentView> {
  return views.filter((view) => view.comment.anchor.messageId === messageId);
}

/** A revision the person has not opened yet; `seen` holds `commentKey` values. */
export function isUnseenRevision(comment: Comment, seen: ReadonlySet<string>): boolean {
  return comment.revisedAt !== null && !seen.has(commentRevisionKey(comment));
}

export function commentRevisionKey(comment: Comment): string {
  return `${comment.threadId}:${comment.id}:${comment.revisedAt ?? ""}`;
}

/**
 * Comments whose highlights start on the same line share one marker. `top` is each comment's
 * first line, in pixels from the message's top.
 */
export function groupCommentMarkers<T extends { readonly top: number }>(
  placed: ReadonlyArray<T>,
  lineTolerance = 6,
): ReadonlyArray<{ readonly top: number; readonly items: ReadonlyArray<T> }> {
  const groups: Array<{ top: number; items: Array<T> }> = [];
  for (const item of [...placed].sort((left, right) => left.top - right.top)) {
    const last = groups.at(-1);
    if (last !== undefined && item.top - last.top <= lineTolerance) last.items.push(item);
    else groups.push({ top: item.top, items: [item] });
  }
  return groups;
}
