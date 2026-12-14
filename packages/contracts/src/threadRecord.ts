import * as Schema from "effect/Schema";

import { IsoDateTime, MessageId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { DecisionScope, DecisionWidening } from "./decisionScope.ts";

/** Confirmed entries a thread's own record holds; each reaches the model whole. */
export const THREAD_RECORD_MAX_ENTRIES = 24;
/**
 * The estimated tokens servers before full delivery let confirmed entries use. Current servers
 * no longer enforce it; previews still report it because older clients require the field.
 */
export const THREAD_RECORD_MAX_TOKENS = 2_000;
/**
 * Proposals waiting for the user. They never reach the model's context automatically, so they have
 * no shared token budget; agents look them up by search instead of reading the queue.
 */
export const THREAD_RECORD_MAX_PROPOSALS = 50;

const EntryId = Schema.String.check(Schema.isUUID());
const PositiveInteger = Schema.Int.check(Schema.isGreaterThan(0));
const NonNegativeInteger = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const singleLine = (maxLength: number) =>
  TrimmedNonEmptyString.check(Schema.isMaxLength(maxLength), Schema.isPattern(/^[^\r\n]+$/));

export const ThreadRecordDraft = Schema.Struct({
  kind: Schema.Literals(["instruction", "decision"]),
  label: singleLine(120),
  text: Schema.String.check(Schema.isMaxLength(4_000), Schema.isPattern(/\S/)),
  appliesTo: singleLine(160),
  until: Schema.optionalKey(
    Schema.String.check(
      Schema.isPattern(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/),
    ),
  ),
  source: Schema.optionalKey(
    Schema.Union([
      Schema.Struct({ kind: Schema.Literal("message"), messageId: MessageId }),
      Schema.Struct({ kind: Schema.Literal("question"), questionId: singleLine(96) }),
    ]),
  ),
});
export type ThreadRecordDraft = typeof ThreadRecordDraft.Type;

export const ThreadRecordEntry = Schema.Struct({
  ...ThreadRecordDraft.fields,
  id: EntryId,
  threadId: ThreadId,
  revision: PositiveInteger,
  position: PositiveInteger,
  author: Schema.Literals(["user", "agent"]),
  writtenAt: IsoDateTime,
  inheritedFrom: Schema.optionalKey(Schema.Struct({ threadId: ThreadId, id: EntryId })),
  /**
   * The state as every client version decodes it. New states are never added here: a reader that
   * meets an unknown literal fails the whole page, so finer statuses ride in `retiredAs`.
   */
  state: Schema.Literals(["proposed", "active", "expired", "retired"]),
  /**
   * Where the entry applies; absent means its own thread. Only the user sets it, through
   * `threadRecord.rescope`. A reader that predates scopes drops it and applies the entry to its
   * own thread alone, which narrows it and never widens it.
   */
  scope: Schema.optionalKey(DecisionScope),
  /**
   * How a retired entry left the record: the user withdrew it while in force, or a proposal was
   * discarded. Absent on entries retired before this was recorded.
   */
  retiredAs: Schema.optionalKey(Schema.Literals(["withdrawn", "discarded"])),
});
export type ThreadRecordEntry = typeof ThreadRecordEntry.Type;

export const ThreadRecordTarget = Schema.Struct({ threadId: ThreadId });
export const ThreadRecordReadInput = Schema.Struct({
  ...ThreadRecordTarget.fields,
  history: Schema.optionalKey(Schema.Boolean),
  after: Schema.optionalKey(NonNegativeInteger),
  view: Schema.optionalKey(Schema.Literals(["current", "expired", "retired", "pending-count"])),
  search: Schema.optionalKey(Schema.String),
});
export type ThreadRecordReadInput = typeof ThreadRecordReadInput.Type;
export const ThreadRecordPage = Schema.Struct({
  entries: Schema.Array(ThreadRecordEntry),
  next: Schema.NullOr(PositiveInteger),
  entryEstimates: Schema.optionalKey(Schema.Record(EntryId, NonNegativeInteger)),
  pendingCount: Schema.optionalKey(NonNegativeInteger),
});
export type ThreadRecordPage = typeof ThreadRecordPage.Type;

export const ThreadRecordAddInput = Schema.Struct({
  ...ThreadRecordTarget.fields,
  id: Schema.optionalKey(
    EntryId.annotate({ description: "Reuse this entry UUID if you retry the same addition." }),
  ),
  entry: ThreadRecordDraft,
});
export type ThreadRecordAddInput = typeof ThreadRecordAddInput.Type;
export const ThreadRecordRetireInput = Schema.Struct({
  ...ThreadRecordTarget.fields,
  id: EntryId,
  expectedRevision: PositiveInteger,
});
export type ThreadRecordRetireInput = typeof ThreadRecordRetireInput.Type;
export const ThreadRecordReviseInput = Schema.Struct({
  ...ThreadRecordRetireInput.fields,
  entry: ThreadRecordDraft,
});
export type ThreadRecordReviseInput = typeof ThreadRecordReviseInput.Type;

/** Put a withdrawn entry back in force, as it was before the withdrawal. */
export const ThreadRecordRestoreInput = ThreadRecordRetireInput;
export type ThreadRecordRestoreInput = typeof ThreadRecordRestoreInput.Type;

/**
 * Move an entry in force to another scope. A scope reaching further than its current one must
 * carry the reach the user saw and accepted, which still has to match.
 */
export const ThreadRecordRescopeInput = Schema.Struct({
  ...ThreadRecordRetireInput.fields,
  scope: DecisionScope,
  widening: Schema.optionalKey(DecisionWidening),
});
export type ThreadRecordRescopeInput = typeof ThreadRecordRescopeInput.Type;

export const ThreadRecordPreview = Schema.Struct({
  text: Schema.String,
  estimatedTokens: NonNegativeInteger,
  header: Schema.String,
  headerTokens: NonNegativeInteger,
  budget: Schema.Struct({
    maxTokens: PositiveInteger,
    estimatedTokens: NonNegativeInteger,
  }),
  entries: Schema.Array(
    Schema.Struct({
      entry: ThreadRecordEntry,
      text: Schema.String,
      estimatedTokens: NonNegativeInteger,
    }),
  ),
});
export type ThreadRecordPreview = typeof ThreadRecordPreview.Type;

export class ThreadRecordError extends Schema.TaggedError<ThreadRecordError>()(
  "ThreadRecordError",
  {
    code: Schema.Literals([
      "not_found",
      "conflict",
      "permission",
      "limit",
      "invalid",
      "scope",
      "widen",
      "restore",
      "storage",
    ]),
    /** Which limit a `limit` failure hit. Only older servers report the two token limits. */
    limit: Schema.optionalKey(
      Schema.Literals(["proposals", "confirmed-entries", "confirmed-tokens", "entry-tokens"]),
    ),
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {
  override get message(): string {
    switch (this.code) {
      case "not_found":
        return "The thread or record entry is unavailable.";
      case "conflict":
        return "The entry changed. Read the record again before editing it.";
      case "permission":
        return "The user manages confirmed entries. Agents can edit or retire proposed entries.";
      case "limit":
        switch (this.limit) {
          case "proposals":
            return `The record already holds ${THREAD_RECORD_MAX_PROPOSALS} proposals waiting for the user. Name the instruction in your reply so the user can confirm it once they have reviewed waiting proposals; never retire, revise or shorten one to make room.`;
          case "confirmed-entries":
            return `The record already holds ${THREAD_RECORD_MAX_ENTRIES} confirmed entries. Retire one before confirming or adding another.`;
          case "confirmed-tokens":
            return `Confirmed entries can use ${THREAD_RECORD_MAX_TOKENS} estimated tokens together, and this change would exceed that. Shorten or retire confirmed entries first.`;
          case "entry-tokens":
            return `One entry can use at most ${THREAD_RECORD_MAX_TOKENS} estimated tokens, the budget all confirmed entries share. Shorten this entry.`;
          case undefined:
            return `The record can hold ${THREAD_RECORD_MAX_ENTRIES} confirmed entries and ${THREAD_RECORD_MAX_PROPOSALS} proposals. Retire entries before adding more.`;
        }
      case "invalid":
        return "Enter a valid expiration timestamp in the future.";
      case "scope":
        return "That scope is unavailable to this thread, or the entry is not in force.";
      case "widen":
        return "That scope reaches a different number of threads than you confirmed. Review its reach and confirm again.";
      case "restore":
        return "Only an entry withdrawn while in force can be put back, and only before its end date.";
      case "storage":
        return "The thread record could not be stored or read.";
    }
  }
}
