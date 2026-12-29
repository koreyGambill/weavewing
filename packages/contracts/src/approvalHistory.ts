import * as Schema from "effect/Schema";

import { RunId, RuntimeRequestId, ThreadId, TurnItemId } from "./baseSchemas.ts";
import { ProviderRequestKind, RuntimeMode } from "./providerPolicy.ts";

/** Who gave an approval its answer: the user in a Weavewing app, or a program. */
export const ApprovalAnsweredBy = Schema.Literals(["app", "program"]);
export type ApprovalAnsweredBy = typeof ApprovalAnsweredBy.Type;

/** How an approval ended. `answered` is one whose decision the provider kept to itself. */
export const ApprovalOutcome = Schema.Literals([
  "approved",
  "approved-session",
  "approved-always",
  "refused",
  "discussed",
  "answered",
  "cancelled",
  "expired",
]);
export type ApprovalOutcome = typeof ApprovalOutcome.Type;

/**
 * One approval that no longer waits. `action` is the start of what was asked, with values that look
 * like secrets hidden; the full command stays in the thread's chat.
 */
export const AnsweredApproval = Schema.Struct({
  requestId: RuntimeRequestId,
  threadId: ThreadId,
  threadTitle: Schema.String,
  /** The thread that started this one as its helper. */
  lead: Schema.optional(Schema.Struct({ threadId: ThreadId, title: Schema.String })),
  runId: Schema.NullOr(RunId),
  /** Its place in the thread's chat. */
  itemId: Schema.NullOr(TurnItemId),
  kind: ProviderRequestKind,
  action: Schema.optional(Schema.String),
  outcome: ApprovalOutcome,
  askedAt: Schema.String,
  endedAt: Schema.String,
  /** The provider's own reason for asking, when it gave one. */
  reason: Schema.optional(Schema.String),
  /** The thread's permission mode when it asked. Absent on older requests, like `answeredBy`. */
  runtimeMode: Schema.optional(RuntimeMode),
  answeredBy: Schema.optional(ApprovalAnsweredBy),
});
export type AnsweredApproval = typeof AnsweredApproval.Type;

export const ApprovalHistoryInput = Schema.Struct({
  /** This thread and its helpers; absent for every thread. */
  threadId: Schema.optional(ThreadId),
  /** Words in a thread's title or the kind of action. Commands are never searched. */
  query: Schema.optional(Schema.String.check(Schema.isMaxLength(200))),
  /** `nextCursor` of the page before. */
  cursor: Schema.optional(Schema.String.check(Schema.isMaxLength(500))),
});
export type ApprovalHistoryInput = typeof ApprovalHistoryInput.Type;

export const ApprovalHistoryPage = Schema.Struct({
  approvals: Schema.Array(AnsweredApproval),
  nextCursor: Schema.NullOr(Schema.String),
});
export type ApprovalHistoryPage = typeof ApprovalHistoryPage.Type;

/** What each kind of action is called, in rows and in search. */
export const APPROVAL_KIND_LABEL: Record<ProviderRequestKind, string> = {
  command: "Run a command",
  "file-read": "Read a file",
  "file-change": "Change files",
  "mcp-elicitation": "Use a tool",
  permission: "Get a permission",
};

export class ApprovalHistoryError extends Schema.TaggedError<ApprovalHistoryError>()(
  "ApprovalHistoryError",
  { cause: Schema.optional(Schema.Defect()) },
) {
  override get message(): string {
    return "Could not read the answered approvals.";
  }
}
