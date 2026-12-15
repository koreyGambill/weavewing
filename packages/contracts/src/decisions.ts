import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { DecisionScope, DecisionWidening } from "./decisionScope.ts";
import { ThreadRecordEntry } from "./threadRecord.ts";

export { DecisionScope, DecisionWidening };

/** An environment's decision number, D-1, D-2, ...; never given out again. */
export const DecisionId = Schema.String.check(Schema.isPattern(/^D-[1-9]\d{0,8}$/));
export type DecisionId = typeof DecisionId.Type;

/**
 * Characters a reader cannot see: control characters other than tab and line breaks, format
 * characters such as zero-width spaces and bidirectional overrides, and Unicode tags.
 */
const DECISION_INVISIBLE_CHARACTERS =
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\p{Cf}\u{E0000}-\u{E007F}]/gu;

/** Wording as some threads read it: any invisible characters removed. */
export const withoutInvisibleCharacters = (text: string) =>
  text.replaceAll(DECISION_INVISIBLE_CHARACTERS, "");

/**
 * Stored wording. It has no character filter, so a row written before the filter still decodes
 * and can be listed and withdrawn; readers strip what the filter would refuse.
 */
const storedWording = TrimmedNonEmptyString.check(Schema.isMaxLength(1_000));

const decisionWording = storedWording.check(
  Schema.makeFilter((text: string) => text.search(DECISION_INVISIBLE_CHARACTERS) === -1, {
    expected: "text without invisible characters, such as zero-width spaces or direction overrides",
  }),
);

/** Wording an agent or the user sends. */
export const DecisionText = decisionWording;
/** The user's condition, quoted exactly as they wrote it. */
export const DecisionCondition = decisionWording;

/** An ISO date and time with a UTC offset, on one line. */
export const DecisionDate = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/),
);

export const DecisionExpiry = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("replaced") }),
  Schema.Struct({ kind: Schema.Literal("date"), at: DecisionDate }),
]);
export type DecisionExpiry = typeof DecisionExpiry.Type;

/** A decision takes effect only once the user confirms it. */
export const DecisionState = Schema.Literals([
  "awaiting",
  "confirmed",
  "replaced",
  "expired",
  "discarded",
  "withdrawn",
]);
export type DecisionState = typeof DecisionState.Type;

export const Decision = Schema.Struct({
  id: DecisionId,
  text: storedWording,
  condition: Schema.optionalKey(storedWording),
  scope: DecisionScope,
  expiry: DecisionExpiry,
  /** The thread that recorded it, and the question whose answer it came from. */
  source: Schema.Struct({
    threadId: ThreadId,
    questionId: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(32))),
  }),
  state: DecisionState,
  replaces: Schema.optionalKey(DecisionId),
  replacedBy: Schema.optionalKey(DecisionId),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type Decision = typeof Decision.Type;

/** A scope the user can choose for a thread's decision, with how many threads it reaches. */
export const DecisionScopeOption = Schema.Struct({
  scope: DecisionScope,
  threadCount: NonNegativeInt,
});
export type DecisionScopeOption = typeof DecisionScopeOption.Type;

export const DecisionListInput = Schema.Struct({ threadId: ThreadId });
export type DecisionListInput = typeof DecisionListInput.Type;

/**
 * The decisions a thread recorded, the scopes its decisions can take, and the decisions they
 * replace, which may come from other threads.
 */
export const DecisionList = Schema.Struct({
  decisions: Schema.Array(Decision),
  scopes: Schema.Array(DecisionScopeOption),
  replaced: Schema.Array(Decision),
});
export type DecisionList = typeof DecisionList.Type;

/** What the user can set while confirming: scope and expiry default to the agent's proposal. */
const DecisionChoice = {
  scope: Schema.optionalKey(DecisionScope),
  expiry: Schema.optionalKey(DecisionExpiry),
};

/** An agent's proposal always applies to its own thread; only the user widens it. */
export const DecisionCreateInput = Schema.Struct({
  threadId: ThreadId,
  text: DecisionText,
  condition: Schema.optionalKey(DecisionCondition),
  expiry: DecisionExpiry,
  questionId: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(32))),
  replaces: Schema.optionalKey(DecisionId),
});
export type DecisionCreateInput = typeof DecisionCreateInput.Type;

/**
 * A decision the user writes from the Decisions panel. It takes effect at once, from no question;
 * a scope beyond the thread needs `widening`.
 */
export const DecisionAuthorInput = Schema.Struct({
  threadId: ThreadId,
  text: DecisionText,
  condition: Schema.optionalKey(DecisionCondition),
  scope: DecisionScope,
  expiry: DecisionExpiry,
  widening: Schema.optionalKey(DecisionWidening),
});
export type DecisionAuthorInput = typeof DecisionAuthorInput.Type;

/**
 * Move a decision in force to another scope. `from` is the scope the user saw, so a decision
 * changed since is refused. The decision is replaced by one with the new scope, so history keeps
 * the reach it had; a wider scope needs `widening`.
 */
export const DecisionRescopeInput = Schema.Struct({
  id: DecisionId,
  from: DecisionScope,
  scope: DecisionScope,
  widening: Schema.optionalKey(DecisionWidening),
});
export type DecisionRescopeInput = typeof DecisionRescopeInput.Type;

export const DecisionConfirmInput = Schema.Struct({ id: DecisionId, ...DecisionChoice });
export type DecisionConfirmInput = typeof DecisionConfirmInput.Type;

/**
 * The user's own wording, in force at once; a condition left out clears the agent's. Without
 * `confirmed` it settles an awaiting decision. With it, the source thread and `updatedAt` the user
 * opened, it replaces that decision in force at the same scope and end date, refused if it changed
 * since. A server without `confirmed` refuses, because the decision is not awaiting.
 */
export const DecisionCorrectInput = Schema.Struct({
  id: DecisionId,
  text: DecisionText,
  condition: Schema.optionalKey(DecisionCondition),
  ...DecisionChoice,
  confirmed: Schema.optionalKey(Schema.Struct({ threadId: ThreadId, updatedAt: IsoDateTime })),
}).check(
  Schema.makeFilter(
    (input) =>
      input.confirmed === undefined || (input.scope === undefined && input.expiry === undefined),
    { expected: "an edit of a decision in force that keeps its scope and end date" },
  ),
);
export type DecisionCorrectInput = typeof DecisionCorrectInput.Type;

export const DecisionDiscardInput = Schema.Struct({ id: DecisionId });
export type DecisionDiscardInput = typeof DecisionDiscardInput.Type;

/** Take a confirmed decision out of force; it reads as withdrawn. */
export const DecisionWithdrawInput = Schema.Struct({ id: DecisionId });
export type DecisionWithdrawInput = typeof DecisionWithdrawInput.Type;

/** Put a withdrawn decision back in force, as it was before the withdraw. */
export const DecisionRestoreInput = Schema.Struct({ id: DecisionId });
export type DecisionRestoreInput = typeof DecisionRestoreInput.Type;

export const DecisionOverviewInput = Schema.Struct({ threadId: ThreadId });
export type DecisionOverviewInput = typeof DecisionOverviewInput.Type;

/** A thread another thread's decision came from. An archived thread's decisions stay in force. */
export const DecisionSourceThread = Schema.Struct({
  threadId: ThreadId,
  title: Schema.String,
  archived: Schema.Boolean,
});
export type DecisionSourceThread = typeof DecisionSourceThread.Type;

/** The decisions block a new thread in this thread's project would receive with its first turn. */
export const DecisionNewThreadPreview = Schema.Struct({
  text: Schema.String,
  bytes: NonNegativeInt,
  maxBytes: NonNegativeInt,
  estimatedTokens: NonNegativeInt,
  /** The decisions the text names; others in force for a new thread did not fit the cap. */
  shown: Schema.Array(DecisionId),
});
export type DecisionNewThreadPreview = typeof DecisionNewThreadPreview.Type;

/**
 * Thread record entries for the Decisions panel. `inForce` holds the confirmed entries that reach
 * the thread, its own and those other threads scoped to its project or everywhere, in the order
 * the agent receives them. `proposed` holds the thread's own proposals awaiting the user.
 */
export const DecisionRecordOverview = Schema.Struct({
  inForce: Schema.Array(ThreadRecordEntry),
  proposed: Schema.Array(ThreadRecordEntry),
});
export type DecisionRecordOverview = typeof DecisionRecordOverview.Type;

/**
 * What applies to a thread now: the decisions in force for it, the decisions it recorded that
 * await the user, the reach of each scope, the threads its received decisions came from, and
 * what a new thread in its project would start with.
 */
export const DecisionOverview = Schema.Struct({
  inForce: Schema.Array(Decision),
  awaiting: Schema.Array(DecisionId),
  scopes: Schema.Array(DecisionScopeOption),
  /** The other threads that in-force decisions and record entries came from. */
  sources: Schema.Array(DecisionSourceThread),
  newThread: DecisionNewThreadPreview,
  /**
   * The thread record beside the decisions: standing instructions, and decision entries recorded
   * before decisions had their own store. Absent from servers that predate it.
   */
  record: Schema.optionalKey(DecisionRecordOverview),
});
export type DecisionOverview = typeof DecisionOverview.Type;

/** A page of a thread's decision history, older than `before` when given. */
export const DecisionHistoryInput = Schema.Struct({
  threadId: ThreadId,
  before: Schema.optionalKey(PositiveInt),
});
export type DecisionHistoryInput = typeof DecisionHistoryInput.Type;

/**
 * Newest first: every decision the thread recorded, in every state, and every decision from
 * another thread that reached it at some point. `next` reads the page after this one.
 */
export const DecisionHistoryPage = Schema.Struct({
  decisions: Schema.Array(Decision),
  sources: Schema.Array(DecisionSourceThread),
  next: Schema.NullOr(PositiveInt),
});
export type DecisionHistoryPage = typeof DecisionHistoryPage.Type;

/** Why a withdrawn decision cannot go back in force. */
export const DecisionRestoreRefusal = Schema.Literals([
  "not_withdrawn",
  "expired",
  "source_deleted",
  "replaced",
]);

export class DecisionError extends Schema.TaggedError<DecisionError>()("DecisionError", {
  code: Schema.Literals(["not_found", "state", "restore", "scope", "widen", "expiry", "storage"]),
  restore: Schema.optionalKey(DecisionRestoreRefusal),
  cause: Schema.optionalKey(Schema.Defect()),
}) {
  override get message(): string {
    switch (this.code) {
      case "not_found":
        return "The thread or decision is unavailable.";
      case "state":
        return "The decision changed. Only a decision awaiting confirmation can be confirmed or discarded, only one awaiting confirmation or unchanged since you opened it can be edited, only a confirmed one can be withdrawn, and a new decision can replace only one in force for its thread.";
      case "restore":
        switch (this.restore) {
          case "expired":
            return "This decision's end date has passed, so it can't be put back in force.";
          case "source_deleted":
            return "The thread or project this decision came from was deleted, so it can't be put back in force.";
          case "replaced":
            return "A newer decision replaces this one, so it can't be put back in force.";
          default:
            return "Only a withdrawn decision can be put back in force.";
        }
      case "scope":
        return "That scope is unavailable to this thread.";
      case "widen":
        return "That scope reaches a different number of threads than you confirmed. Review its reach and confirm again.";
      case "expiry":
        return "Enter an expiry date in the future.";
      case "storage":
        return "The decision could not be stored or read.";
    }
  }
}

/** The decision's scope as the user reads it: "This thread", a project name, or "Everywhere". */
export function decisionScopeLabel(scope: DecisionScope): string {
  switch (scope.kind) {
    case "thread":
      return "This thread";
    case "project":
      return `Project ${scope.label}`;
    case "everywhere":
      return "Everywhere";
  }
}

const scopeReach: Record<DecisionScope["kind"], number> = {
  thread: 0,
  project: 1,
  everywhere: 2,
};

/** Whether `next` reaches further than `current`, which the user confirms once more. */
export function decisionScopeWidens(current: DecisionScope, next: DecisionScope): boolean {
  return scopeReach[next.kind] > scopeReach[current.kind];
}
