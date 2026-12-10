import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  NonNegativeInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { GroupId } from "./groups.ts";

/** An environment's decision number, D-1, D-2, ...; never given out again. */
export const DecisionId = Schema.String.check(Schema.isPattern(/^D-[1-9]\d{0,8}$/));
export type DecisionId = typeof DecisionId.Type;

export const DecisionText = TrimmedNonEmptyString.check(Schema.isMaxLength(1_000));
/** The user's condition, quoted exactly as they wrote it. */
export const DecisionCondition = TrimmedNonEmptyString.check(Schema.isMaxLength(1_000));

export const DecisionScopeKind = Schema.Literals(["thread", "group", "project", "everywhere"]);
export type DecisionScopeKind = typeof DecisionScopeKind.Type;

/** Where a decision applies. `label` is the group or project name when the scope was chosen. */
export const DecisionScope = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("thread") }),
  Schema.Struct({ kind: Schema.Literal("group"), groupId: GroupId, label: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("project"), projectId: ProjectId, label: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("everywhere") }),
]);
export type DecisionScope = typeof DecisionScope.Type;

export const DecisionExpiry = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("replaced") }),
  Schema.Struct({ kind: Schema.Literal("date"), at: IsoDateTime }),
]);
export type DecisionExpiry = typeof DecisionExpiry.Type;

/** A decision takes effect only once the user confirms it. */
export const DecisionState = Schema.Literals([
  "awaiting",
  "confirmed",
  "replaced",
  "expired",
  "discarded",
]);
export type DecisionState = typeof DecisionState.Type;

export const Decision = Schema.Struct({
  id: DecisionId,
  text: DecisionText,
  condition: Schema.optionalKey(DecisionCondition),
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

export const DecisionCreateInput = Schema.Struct({
  threadId: ThreadId,
  text: DecisionText,
  condition: Schema.optionalKey(DecisionCondition),
  scope: DecisionScopeKind,
  expiry: DecisionExpiry,
  questionId: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(32))),
  replaces: Schema.optionalKey(DecisionId),
});
export type DecisionCreateInput = typeof DecisionCreateInput.Type;

export const DecisionConfirmInput = Schema.Struct({ id: DecisionId, ...DecisionChoice });
export type DecisionConfirmInput = typeof DecisionConfirmInput.Type;

/** The user's own wording, which takes effect at once because the user wrote it. */
export const DecisionCorrectInput = Schema.Struct({
  id: DecisionId,
  text: DecisionText,
  ...DecisionChoice,
});
export type DecisionCorrectInput = typeof DecisionCorrectInput.Type;

export const DecisionDiscardInput = Schema.Struct({ id: DecisionId });
export type DecisionDiscardInput = typeof DecisionDiscardInput.Type;

/** Confirm a new decision in place of a confirmed one, which then reads as replaced. */
export const DecisionReplaceInput = Schema.Struct({
  id: DecisionId,
  text: DecisionText,
  ...DecisionChoice,
});
export type DecisionReplaceInput = typeof DecisionReplaceInput.Type;

export class DecisionError extends Schema.TaggedError<DecisionError>()("DecisionError", {
  code: Schema.Literals(["not_found", "state", "scope", "expiry", "storage"]),
  cause: Schema.optionalKey(Schema.Defect()),
}) {
  override get message(): string {
    switch (this.code) {
      case "not_found":
        return "The thread or decision is unavailable.";
      case "state":
        return "The decision changed. Only a decision awaiting confirmation can be confirmed, corrected or discarded, and a new decision can replace only one in force for its thread.";
      case "scope":
        return "That scope is unavailable to this thread. A group scope needs the thread to belong to exactly one group.";
      case "expiry":
        return "Enter an expiry date in the future.";
      case "storage":
        return "The decision could not be stored or read.";
    }
  }
}

/** The decision's scope as the user reads it: "This thread", a group or project name, or "Everywhere". */
export function decisionScopeLabel(scope: DecisionScope): string {
  switch (scope.kind) {
    case "thread":
      return "This thread";
    case "group":
      return scope.label;
    case "project":
      return `Project ${scope.label}`;
    case "everywhere":
      return "Everywhere";
  }
}

const scopeReach: Record<DecisionScopeKind, number> = {
  thread: 0,
  group: 1,
  project: 2,
  everywhere: 3,
};

/** Whether `next` reaches further than `current`, which the user confirms once more. */
export function decisionScopeWidens(current: DecisionScope, next: DecisionScope): boolean {
  return scopeReach[next.kind] > scopeReach[current.kind];
}
