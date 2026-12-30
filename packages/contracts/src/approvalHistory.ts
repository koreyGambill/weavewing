import * as Schema from "effect/Schema";

import { RunId, RuntimeRequestId, ThreadId, TurnItemId } from "./baseSchemas.ts";
import { ProviderRequestKind, RuntimeMode } from "./providerPolicy.ts";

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
 * One approval that no longer waits. `action` is the start of what was asked, ending where something
 * that looks like a secret begins; the full command stays in the thread's chat.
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
  /** Something may follow the secret that ended `action`, such as another command. */
  more: Schema.optional(Schema.Boolean),
  outcome: ApprovalOutcome,
  /** Nobody was asked: an earlier choice of the user's already allowed it. */
  allowedEarlier: Schema.optional(Schema.Boolean),
  askedAt: Schema.String,
  endedAt: Schema.String,
  /** Why it was asked, by the provider or else in the agent's words, when either was given. */
  reason: Schema.optional(Schema.String),
  /** The mode the thread was set to when it asked. Absent on older requests. */
  runtimeMode: Schema.optional(RuntimeMode),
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
