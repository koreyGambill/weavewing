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

/** An ISO date and time with a UTC offset, on one line. */
const RecordUntil = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/),
);

export const ThreadRecordDraft = Schema.Struct({
  kind: Schema.Literals(["instruction", "decision"]),
  label: singleLine(120),
  text: Schema.String.check(Schema.isMaxLength(4_000), Schema.isPattern(/\S/)),
  appliesTo: singleLine(160),
  until: Schema.optionalKey(RecordUntil),
  source: Schema.optionalKey(
    Schema.Union([
      Schema.Struct({ kind: Schema.Literal("message"), messageId: MessageId }),
      Schema.Struct({ kind: Schema.Literal("question"), questionId: singleLine(96) }),
    ]),
  ),
});
export type ThreadRecordDraft = typeof ThreadRecordDraft.Type;

/** What an agent did to a temporary override with one revision. */
export const ThreadRecordOverrideAction = Schema.Literals(["applied", "updated", "ended"]);
export type ThreadRecordOverrideAction = typeof ThreadRecordOverrideAction.Type;

/** Why an agent applied, changed or ended an override, in its own words. */
export const ThreadRecordOverrideReason = singleLine(500);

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
   * Where the entry applies; absent means its own thread. An agent sets it when it applies an
   * override, and only the user changes it after that, through `threadRecord.rescope`. A reader
   * that predates scopes drops it and applies the entry to its own thread alone, which narrows it
   * and never widens it.
   */
  scope: Schema.optionalKey(DecisionScope),
  /**
   * How a retired entry left the record: the user withdrew it while in force, or a proposal was
   * discarded. Absent on entries retired before this was recorded.
   */
  retiredAs: Schema.optionalKey(Schema.Literals(["withdrawn", "discarded"])),
  /**
   * Set only on a revision an agent wrote through an override action, which took effect at once:
   * what it did, why, and the thread whose agent did it, which may differ from `threadId`. A later
   * revision by anyone else, and a fork's copy, leave it out. Readers that predate it drop it and
   * still show the entry as an override in force or ended.
   */
  overrideChange: Schema.optionalKey(
    Schema.Struct({
      action: ThreadRecordOverrideAction,
      reason: ThreadRecordOverrideReason,
      /** Absent on changes recorded before agents could act on other threads. */
      actorThreadId: Schema.optionalKey(ThreadId),
    }),
  ),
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

/**
 * A steer joins a running turn. If the turn ends before the provider takes it, the steer
 * is dropped. Every affected thread still receives the override on its next turn.
 */
export const ThreadRecordSteerOutcome = Schema.Literals([
  "steered",
  "turn_ended",
  "unavailable",
  "not_permitted",
  "failed",
]);
export type ThreadRecordSteerOutcome = typeof ThreadRecordSteerOutcome.Type;

/**
 * The threads with a running turn that an override sent at once reached, by its committed scope.
 * Every thread it reaches also gets it on its next turn, whatever happened here.
 */
export const ThreadRecordImmediateDelivery = Schema.Struct({
  threads: Schema.Array(Schema.Struct({ threadId: ThreadId, outcome: ThreadRecordSteerOutcome })),
});
export type ThreadRecordImmediateDelivery = typeof ThreadRecordImmediateDelivery.Type;

/**
 * Asks to also send an override, an entry with `until`, into the running turns of the threads its
 * scope reaches, as a steer. A retry with the same `id` sends nothing twice.
 */
const SendImmediately = Schema.optionalKey(
  Schema.Boolean.annotate({
    description:
      "Also send it now into the running turns of the agents it reaches, without stopping them.",
  }),
);

/**
 * A user's addition to the record. `scope` puts a dated entry, an override, in force for its
 * project or everywhere as it is written; a scope wider than the thread must carry the `widening`
 * the user saw, as `rescope` requires. `sendImmediately` needs an override.
 */
export const ThreadRecordAddRequest = Schema.Struct({
  ...ThreadRecordAddInput.fields,
  scope: Schema.optionalKey(DecisionScope),
  widening: Schema.optionalKey(DecisionWidening),
  sendImmediately: SendImmediately,
});
export type ThreadRecordAddRequest = typeof ThreadRecordAddRequest.Type;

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

/** An override's own wording and end. It always ends; an agent never writes permanent guidance. */
export const ThreadRecordOverrideDraft = Schema.Struct({
  label: ThreadRecordDraft.fields.label,
  text: ThreadRecordDraft.fields.text,
  appliesTo: ThreadRecordDraft.fields.appliesTo,
  until: RecordUntil,
});
export type ThreadRecordOverrideDraft = typeof ThreadRecordOverrideDraft.Type;

/**
 * An agent applies a temporary override in force at once to `threadId`. `scope` reaches that thread
 * by default, every thread in its project with `project`, or every thread here with `everywhere`.
 */
export const ThreadRecordOverrideApplyInput = Schema.Struct({
  ...ThreadRecordTarget.fields,
  id: ThreadRecordAddInput.fields.id,
  override: ThreadRecordOverrideDraft,
  scope: Schema.optionalKey(Schema.Literals(["thread", "project", "everywhere"])),
  reason: ThreadRecordOverrideReason,
  sendImmediately: SendImmediately,
});
export type ThreadRecordOverrideApplyInput = typeof ThreadRecordOverrideApplyInput.Type;

/** An entry as written, with what sending it at once did when that was asked. */
export const ThreadRecordAppliedEntry = Schema.Struct({
  ...ThreadRecordEntry.fields,
  immediateDelivery: Schema.optionalKey(ThreadRecordImmediateDelivery),
});
export type ThreadRecordAppliedEntry = typeof ThreadRecordAppliedEntry.Type;

/** An agent changes the wording or end of an override in force in `threadId`; its scope stays. */
export const ThreadRecordOverrideUpdateInput = Schema.Struct({
  ...ThreadRecordRetireInput.fields,
  override: ThreadRecordOverrideDraft,
  reason: ThreadRecordOverrideReason,
});
export type ThreadRecordOverrideUpdateInput = typeof ThreadRecordOverrideUpdateInput.Type;

/** An agent ends an override in force in `threadId` before its date. */
export const ThreadRecordOverrideEndInput = Schema.Struct({
  ...ThreadRecordRetireInput.fields,
  reason: ThreadRecordOverrideReason,
});
export type ThreadRecordOverrideEndInput = typeof ThreadRecordOverrideEndInput.Type;

/**
 * One override change an agent made: `entry` is the revision it wrote, `before` the one it changed,
 * `current` the entry now. Undo acts on `entry.threadId`, which may be another thread than the one
 * read, and only while their revisions match: retire `applied`, revise `updated` to `before`,
 * restore `ended`, with `entry.revision` expected.
 */
export const ThreadRecordOverrideActivity = Schema.Struct({
  sequence: PositiveInteger,
  entry: ThreadRecordEntry,
  before: Schema.optionalKey(ThreadRecordEntry),
  current: ThreadRecordEntry,
  /** The title of the thread that holds the entry. */
  threadTitle: Schema.optionalKey(Schema.String),
  /** The title of the thread whose agent made the change, when it was recorded. */
  actorThreadTitle: Schema.optionalKey(Schema.String),
});
export type ThreadRecordOverrideActivity = typeof ThreadRecordOverrideActivity.Type;

/**
 * Override changes agents made that concern a thread, newest first: those on its own entries, those
 * its own agent made in other threads, and those on other threads' entries whose changed revision
 * and current revision both reach it by project or everywhere scope. Pass `next` as `before`.
 */
export const ThreadRecordActivityInput = Schema.Struct({
  ...ThreadRecordTarget.fields,
  /** Only unacknowledged changes this thread issued, even when another thread holds the entry. */
  pendingOnly: Schema.optionalKey(Schema.Boolean),
  before: Schema.optionalKey(PositiveInteger),
});
export type ThreadRecordActivityInput = typeof ThreadRecordActivityInput.Type;
export const ThreadRecordActivityPage = Schema.Struct({
  /** Older servers omit this, so clients can distinguish unfiltered history from pending changes. */
  pendingOnly: Schema.optionalKey(Schema.Boolean),
  items: Schema.Array(ThreadRecordOverrideActivity),
  next: Schema.NullOr(PositiveInteger),
});
export type ThreadRecordActivityPage = typeof ThreadRecordActivityPage.Type;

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
        return "The user manages confirmed entries. Agents can edit or retire proposed entries, and update or end temporary overrides while they are in force.";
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
