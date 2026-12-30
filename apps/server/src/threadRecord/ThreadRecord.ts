import * as EffectNodeCrypto from "@effect/platform-node/NodeCrypto";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- UUIDs identify record entries across revisions.
import * as NodeCrypto from "node:crypto";
import {
  overrideNotificationId,
  OVERRIDE_NOTIFICATION_PREFIX,
  THREAD_RECORD_MAX_ENTRIES,
  THREAD_RECORD_MAX_PROPOSALS,
  THREAD_RECORD_MAX_TOKENS,
  isDelegatedAppThread,
  type OrchestrationV2AppThread,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2ContextTransfer,
  ThreadRecordEntry,
  ThreadRecordDraft,
  ThreadRecordError,
  type ThreadId,
  type ThreadRecordAddInput,
  type ThreadRecordPage,
  type ThreadRecordPreview,
  type ThreadRecordReadInput,
  type ThreadRecordRetireInput,
  type ThreadRecordReviseInput,
  type ThreadRecordRescopeInput,
  type ThreadRecordRestoreInput,
  type ThreadRecordActivityInput,
  type ThreadRecordActivityPage,
  type ThreadRecordOverrideApplyInput,
  type ThreadRecordOverrideDraft,
  type ThreadRecordOverrideEndInput,
  type ThreadRecordOverrideUpdateInput,
  type DecisionRecordOverview,
  type DecisionScope,
  type DecisionWidening,
  type ProjectId,
  type ProviderThreadId,
} from "@weave/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlError from "effect/sql/SqlError";

import * as Notifications from "../notifications/NotificationService.ts";
import { isGoalLookThread } from "../orchestration-v2/groups/goalLookThread.ts";

import {
  currentUserMessage,
  deliveredUserMessage,
} from "../orchestration-v2/currentUserMessage.ts";
import { makeStoreReads, threadHome } from "../profiles/homes.ts";
import {
  chooseScope,
  readScopeThread,
  sameScope,
  scopeOptionsQuery,
} from "../decisions/scopeOptions.ts";
import { agentHome, threadsElsewhere } from "../profiles/homes.ts";
import {
  estimateRecordEntryTokens,
  fingerprintKeys,
  mergeFingerprints,
  recordFingerprint,
  renderCompactionRestore,
  renderRecordDelivery,
  renderThreadRecord,
} from "./renderThreadRecord.ts";

type Author = ThreadRecordEntry["author"];

type PromptDeliveryKey = {
  readonly providerThreadId: ProviderThreadId;
  readonly nativeThreadId: string;
};

/**
 * Whether a compaction restore asks for missing standing instructions: only during a turn in a
 * thread the user works in directly, never a delegated, side-chat or archived context thread, and
 * never a scheduled, automation or wake turn, which no one is present to confirm.
 */
export const asksForMissingInstructions = (
  thread: Pick<OrchestrationV2AppThread, "lineage" | "delegatedFrom">,
  message: Pick<OrchestrationV2ConversationMessage, "origin" | "scheduledTaskId">,
): boolean =>
  !isDelegatedAppThread(thread) &&
  thread.lineage.sideChat !== true &&
  thread.lineage.contextArchive === undefined &&
  message.scheduledTaskId === undefined &&
  message.origin?.kind !== "scheduled-task" &&
  message.origin?.kind !== "wake";

export class ThreadRecord extends Context.Service<
  ThreadRecord,
  {
    readonly read: (
      input: ThreadRecordReadInput,
    ) => Effect.Effect<ThreadRecordPage, ThreadRecordError>;
    /**
     * `placement` lets the user give a dated entry a wider scope as it is written, checked as
     * `rescope` checks a widening; a retry must ask for the same scope.
     */
    readonly add: (
      input: ThreadRecordAddInput,
      author: Author,
      placement?: {
        readonly scope: DecisionScope;
        readonly widening?: DecisionWidening | undefined;
      },
    ) => Effect.Effect<ThreadRecordEntry, ThreadRecordError>;
    readonly revise: (
      input: ThreadRecordReviseInput,
      author: Author,
    ) => Effect.Effect<ThreadRecordEntry, ThreadRecordError>;
    readonly retire: (
      input: ThreadRecordRetireInput,
      author: Author,
    ) => Effect.Effect<ThreadRecordEntry, ThreadRecordError>;
    /** Put a withdrawn entry back in force; the user's alone. */
    readonly restore: (
      input: ThreadRecordRestoreInput,
      author: Author,
    ) => Effect.Effect<ThreadRecordEntry, ThreadRecordError>;
    /** Move an entry in force to another scope; the user's alone. */
    readonly rescope: (
      input: ThreadRecordRescopeInput,
      author: Author,
    ) => Effect.Effect<ThreadRecordEntry, ThreadRecordError>;
    /**
     * The agent of `actor` puts a temporary override in force at once, for `input.threadId`, its
     * project or everywhere. Retrying with the same `id` and override returns the entry it made.
     * `beyondThread` is the caller's access to reach every thread in a project or everywhere; a
     * project or everywhere scope requires it to succeed.
     */
    readonly applyOverride: <E>(
      input: ThreadRecordOverrideApplyInput,
      actor: ThreadId,
      beyondThread: Effect.Effect<void, E>,
    ) => Effect.Effect<ThreadRecordEntry, ThreadRecordError | E>;
    /**
     * The agent of `actor` changes an override in force in `input.threadId`; its scope stays. An
     * entry stored with a project or everywhere scope requires `beyondThread` to succeed.
     */
    readonly updateOverride: <E>(
      input: ThreadRecordOverrideUpdateInput,
      actor: ThreadId,
      beyondThread: Effect.Effect<void, E>,
    ) => Effect.Effect<ThreadRecordEntry, ThreadRecordError | E>;
    /**
     * The agent of `actor` ends an override in force in `input.threadId`; the user can restore it.
     * An entry stored with a project or everywhere scope requires `beyondThread` to succeed.
     */
    readonly endOverride: <E>(
      input: ThreadRecordOverrideEndInput,
      actor: ThreadId,
      beyondThread: Effect.Effect<void, E>,
    ) => Effect.Effect<ThreadRecordEntry, ThreadRecordError | E>;
    /** Override changes agents made that concern a thread, newest first, for receipts and Undo. */
    readonly activity: (
      input: ThreadRecordActivityInput,
    ) => Effect.Effect<ThreadRecordActivityPage, ThreadRecordError>;
    /**
     * The live, unarchived threads with a running turn that an entry's committed scope reaches:
     * its own thread, its project's threads or every thread. An agent's change stays in the
     * profile of the thread that holds it.
     */
    readonly runningThreadsReached: (
      entry: Pick<ThreadRecordEntry, "threadId" | "scope" | "overrideChange">,
    ) => Effect.Effect<
      ReadonlyArray<{ readonly threadId: ThreadId; readonly projectId: ProjectId }>,
      ThreadRecordError
    >;
    /** The entries in force for a thread, from it or scoped to reach it, and its proposals. */
    readonly overview: (
      threadId: ThreadId,
    ) => Effect.Effect<DecisionRecordOverview, ThreadRecordError>;
    /** The model-facing text as of now, with each entry's contribution to its estimated cost. */
    readonly preview: (threadId: ThreadId) => Effect.Effect<ThreadRecordPreview, ThreadRecordError>;
    /**
     * The text a provider's compaction hook delivers: the confirmed record and, with `check`, a
     * request to propose standing instructions the summary kept but the record lacks, with the
     * fingerprint of the entries it carries for `noteRestoreDelivery` once it is delivered.
     */
    readonly compactionRestore: (
      threadId: ThreadId,
      options: { readonly check: boolean },
    ) => Effect.Effect<{ readonly text: string; readonly fingerprint: string }, ThreadRecordError>;
    /**
     * Add the entries a delivered restore carried to what the conversation holds. Entries it held
     * before stay until its next ordinary turn acknowledges what it sends, so an ended or
     * withdrawn one is still named or cleared there. A delivery from before fingerprints stays
     * unknown, so that turn still replays the record.
     */
    readonly noteRestoreDelivery: (
      key: PromptDeliveryKey,
      fingerprint: string,
    ) => Effect.Effect<void, ThreadRecordError>;
    /** Copy the entries in force when the fork commits, regardless of its conversation checkpoint. */
    readonly snapshotFork: (
      transfer: Pick<OrchestrationV2ContextTransfer, "sourceThreadId" | "targetThreadId">,
    ) => Effect.Effect<void, ThreadRecordError>;
    /**
     * Read the latest covered and observed compaction ordinals for a provider conversation, and
     * what the channel guidance it last received covered.
     */
    readonly promptDeliveryState: (
      key: PromptDeliveryKey & { readonly threadId: ThreadId; readonly replayCompactions: boolean },
    ) => Effect.Effect<
      {
        readonly covered: number | null;
        readonly latest: number;
        readonly guidanceCovered: number | null;
        readonly guidanceDigest: string | null;
        /** The `recordFingerprint` last delivered; null before fingerprints were kept. */
        readonly recordFingerprint: string | null;
      },
      ThreadRecordError
    >;
    /** Threads whose entries an add, revision or retirement changed, after it commits. */
    readonly changes: Stream.Stream<ThreadId>;
    /** Threads holding live proposals, or whose thread row still counts some. */
    readonly draftThreads: Effect.Effect<ReadonlyArray<ThreadId>, ThreadRecordError>;
    /**
     * Acknowledge the record entries this fingerprint names, through only the compactions known
     * before the accepted prompt.
     */
    readonly notePromptDelivery: (
      key: PromptDeliveryKey,
      throughCompaction: number,
      fingerprint: string,
    ) => Effect.Effect<void, ThreadRecordError>;
    /**
     * The record as a prompt carries it now, split into its standing entries and its exceptions,
     * its fingerprint, and the notices for entries the `delivered` fingerprint names that have
     * since reached their end date unchanged or that the user withdrew.
     */
    readonly promptRecord: (
      threadId: ThreadId,
      delivered: string | null,
    ) => Effect.Effect<
      {
        readonly text: string;
        readonly standing: string;
        readonly exceptions: string;
        readonly fingerprint: string;
        readonly ended: string;
      },
      ThreadRecordError
    >;
    /** Acknowledge channel guidance with this digest, through the compactions known before it. */
    readonly noteGuidanceDelivery: (
      key: PromptDeliveryKey,
      throughCompaction: number,
      digest: string,
    ) => Effect.Effect<void, ThreadRecordError>;
    /** A completed compact command invalidates delivery in this native conversation. */
    readonly resetPromptDelivery: (
      key: PromptDeliveryKey,
    ) => Effect.Effect<void, ThreadRecordError>;
  }
>()("weave/threadRecord/ThreadRecord") {}

const pageSize = 24;
const activityPageSize = 24;
const encode = Schema.encodeEffect(Schema.fromJsonString(ThreadRecordEntry));
const decode = Schema.decodeEffect(Schema.fromJsonString(ThreadRecordEntry));
const sameDraft = Schema.toEquivalence(ThreadRecordDraft);
const storage = (cause: unknown) => new ThreadRecordError({ code: "storage", cause });
const expiry = (entry: ThreadRecordDraft) =>
  entry.until === undefined ? null : Date.parse(entry.until);

/** Only the draft's own fields, so a caller can never set scope or status through a draft. */
const draftFields = (draft: ThreadRecordDraft): ThreadRecordDraft => ({
  kind: draft.kind,
  label: draft.label,
  text: draft.text,
  appliesTo: draft.appliesTo,
  ...(draft.until === undefined ? {} : { until: draft.until }),
  ...(draft.source === undefined ? {} : { source: draft.source }),
});

/** An override as stored: its end date, and the kind and source the entry already had. */
const overrideFields = (
  override: ThreadRecordOverrideDraft,
  { kind, source }: Pick<ThreadRecordDraft, "kind" | "source">,
): ThreadRecordDraft => ({
  kind,
  label: override.label,
  text: override.text,
  appliesTo: override.appliesTo,
  until: override.until,
  ...(source === undefined ? {} : { source }),
});

/**
 * Whether two drafts make the same request. A source on only one side does not tell them apart:
 * an agent often loses the message ID after compaction. Two different sources do.
 */
const sameRequest = (current: ThreadRecordDraft, entry: ThreadRecordDraft) => {
  if (current.source !== undefined && entry.source !== undefined) {
    return sameDraft(draftFields(current), draftFields(entry));
  }
  const { source: _current, ...currentFields } = draftFields(current);
  const { source: _entry, ...entryFields } = draftFields(entry);
  return sameDraft(currentFields, entryFields);
};

/** Where an instruction the user's own message confirms applies, as the record names it. */
const CONFIRMED_APPLIES_TO = "This thread";

/** A confirmed instruction's label: its first line, cut at a word to fit. */
const confirmedLabel = (text: string) => {
  const line = text
    .trim()
    .split(/\r\n|\r|\n/, 1)[0]!
    .trim();
  if (line.length <= 120) return line;
  const cut = line.slice(0, 119);
  const space = cut.lastIndexOf(" ");
  return `${(space >= 60 ? cut.slice(0, space) : cut).trimEnd()}…`;
};

/** A request the user's own message could confirm: an undated instruction not from a question. */
export const confirmable = (entry: ThreadRecordDraft) =>
  entry.kind === "instruction" && entry.until === undefined && entry.source?.kind !== "question";

/**
 * An instruction as stored when the user's own message confirms it. The server writes its label
 * and where it applies, so nothing the agent wrote travels with the user's authority.
 */
const confirmedDraft = (entry: ThreadRecordDraft, source = entry.source): ThreadRecordDraft => ({
  kind: "instruction",
  label: confirmedLabel(entry.text),
  text: entry.text.trim(),
  appliesTo: CONFIRMED_APPLIES_TO,
  ...(source === undefined ? {} : { source }),
});

/**
 * Text that reads as the user's own instruction, with no quoted lines, code, markup or context
 * references that could make it an example or pasted material.
 */
export const plainInstruction = (text: string) =>
  !text.includes("`") &&
  !/^\s*>/m.test(text) &&
  !/<\/?[a-z][\w:-]*[\s/>]/i.test(text) &&
  !/\b[\w-]+:\/\/v\d+\//.test(text);

const validUntil = (until: string) => {
  const date = until.slice(0, 10);
  const calendarDay = DateTime.make(`${date}T00:00:00Z`);
  return (
    Option.isSome(calendarDay) &&
    DateTime.formatIsoDateUtc(calendarDay.value) === date &&
    until.slice(11, 13) !== "24"
  );
};

const stateAt = (entry: ThreadRecordEntry, nowMs: number): ThreadRecordEntry => {
  const expiresAt = expiry(entry);
  return entry.state !== "retired" && expiresAt !== null && expiresAt <= nowMs
    ? { ...entry, state: "expired" }
    : entry;
};

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const written = yield* PubSub.unbounded<ThreadId>();
  const notifications = yield* Notifications.NotificationService;
  const announce = <A extends Pick<ThreadRecordEntry, "threadId">, E, R>(
    effect: Effect.Effect<A, E, R>,
  ) => effect.pipe(Effect.tap((entry) => PubSub.publish(written, entry.threadId)));

  const publishOverride = <E, R>(effect: Effect.Effect<ThreadRecordEntry, E, R>) =>
    notifications
      .commitOverrideWrite(effect, (entry) =>
        overrideNotificationId(entry.threadId, entry.id, entry.revision),
      )
      .pipe(announce);

  const insertRevision = Effect.fn("ThreadRecord.insertRevision")(function* (
    entry: ThreadRecordEntry,
    recordedAt: number,
  ) {
    const payload = yield* encode(entry);
    yield* sql`
      INSERT INTO thread_record_revisions
        (thread_id, entry_id, position, is_current, retired, expires_at_ms, recorded_at_ms, payload_json)
      VALUES (${entry.threadId}, ${entry.id}, ${entry.position}, 1, ${Number(entry.state === "retired")},
        ${expiry(entry)}, ${recordedAt}, ${payload})
    `;
  }, Effect.mapError(storage));

  /** An agent is told the same of a thread in another profile as of one that does not exist. */
  const requireThread = Effect.fn("ThreadRecord.requireThread")(function* (threadId: ThreadId) {
    const [thread] = yield* sql`
      SELECT thread_id FROM orchestration_v2_projection_threads
      WHERE thread_id = ${threadId} AND deleted_at IS NULL
    `.pipe(Effect.mapError(storage));
    const caller = yield* agentHome(sql).pipe(Effect.mapError(storage));
    const hidden =
      caller !== undefined &&
      (yield* threadsElsewhere(sql, caller.homeProfileId, [threadId]).pipe(
        Effect.mapError(storage),
      )).size > 0;
    if (thread === undefined || hidden) return yield* new ThreadRecordError({ code: "not_found" });
  });

  const open = Effect.fn("ThreadRecord.open")(function* (threadId: ThreadId, nowMs: number) {
    const rows = yield* sql<{ payload_json: string }>`
      SELECT payload_json FROM thread_record_revisions
      WHERE thread_id = ${threadId} AND is_current = 1 AND retired = 0
        AND (expires_at_ms IS NULL OR expires_at_ms > ${nowMs})
      ORDER BY position
    `;
    return yield* Effect.forEach(rows, ({ payload_json }) => decode(payload_json));
  }, Effect.mapError(storage));

  const save = Effect.fn("ThreadRecord.save")(function* (entry: ThreadRecordEntry, nowMs: number) {
    const expiresAt = expiry(entry);
    if (
      entry.state !== "retired" &&
      entry.until !== undefined &&
      (expiresAt === null ||
        !Number.isFinite(expiresAt) ||
        expiresAt <= nowMs ||
        !validUntil(entry.until))
    ) {
      return yield* new ThreadRecordError({ code: "invalid" });
    }
    // Confirmed entries reach the agent whole, however long, so only their number is capped.
    if (entry.state !== "retired") {
      const entries = (yield* open(entry.threadId, nowMs)).filter(
        ({ id, state }) => id !== entry.id && state === entry.state,
      );
      entries.push(entry);
      if (entry.state === "proposed") {
        if (entries.length > THREAD_RECORD_MAX_PROPOSALS) {
          return yield* new ThreadRecordError({ code: "limit", limit: "proposals" });
        }
      } else if (entries.length > THREAD_RECORD_MAX_ENTRIES) {
        return yield* new ThreadRecordError({ code: "limit", limit: "confirmed-entries" });
      }
    }
    if (entry.revision > 1) {
      yield* sql`
        UPDATE thread_record_revisions SET is_current = 0
        WHERE thread_id = ${entry.threadId} AND entry_id = ${entry.id} AND is_current = 1
      `.pipe(Effect.mapError(storage));
    }
    yield* insertRevision(entry, nowMs);
    if (entry.overrideChange !== undefined) {
      const issuer = entry.overrideChange.actorThreadId ?? entry.threadId;
      const id = overrideNotificationId(entry.threadId, entry.id, entry.revision);
      yield* sql`INSERT INTO notifications
        (id, created_at, updated_at, severity, title, source_json, thread_id, dedupe_key,
          author_profile_id)
        VALUES (${id}, ${entry.writtenAt}, ${entry.writtenAt}, 'warning',
          'Agent changed an override', json_object('kind', 'agent', 'threadId', ${issuer}), ${issuer}, ${id},
          ${(yield* threadHome(sql, issuer).pipe(Effect.mapError(storage))) ?? null})`.pipe(
        Effect.mapError(storage),
      );
    }
    return stateAt(entry, nowMs);
  });

  /**
   * Write the next revision of a current entry. `next` gets the entry as it stands, without the
   * retirement status, and returns the revision to save or a refusal.
   */
  const mutate = Effect.fn("ThreadRecord.mutate")(
    function* <E = never>(
      input: ThreadRecordRetireInput,
      author: Author,
      next: (
        current: Omit<ThreadRecordEntry, "retiredAs" | "overrideChange">,
        retiredAs: ThreadRecordEntry["retiredAs"],
        nowMs: number,
      ) => Effect.Effect<ThreadRecordEntry, ThreadRecordError | E>,
      _publish: typeof publishOverride = announce,
    ) {
      yield* requireThread(input.threadId);
      const [row] = yield* sql<{ payload_json: string }>`
        SELECT payload_json FROM thread_record_revisions
        WHERE thread_id = ${input.threadId} AND entry_id = ${input.id} AND is_current = 1
      `.pipe(Effect.mapError(storage));
      if (row === undefined) return yield* new ThreadRecordError({ code: "not_found" });
      const {
        retiredAs,
        overrideChange: _change,
        ...current
      } = yield* decode(row.payload_json).pipe(Effect.mapError(storage));
      if (current.revision !== input.expectedRevision) {
        return yield* new ThreadRecordError({ code: "conflict" });
      }
      const now = yield* DateTime.now;
      const nowMs = DateTime.toEpochMillis(now);
      const entry = yield* next(current, retiredAs, nowMs);
      return yield* save(
        { ...entry, revision: current.revision + 1, writtenAt: DateTime.formatIso(now), author },
        nowMs,
      );
    },
    (effect, _input, _author, _next, publish = announce) =>
      sql.withTransaction(effect).pipe(
        Effect.mapError((error) => (SqlError.isSqlError(error) ? storage(error) : error)),
        publish,
      ),
  );

  /** The entry's identity and its scope, which only the user changes once set. */
  const kept = (current: Omit<ThreadRecordEntry, "retiredAs" | "overrideChange">) => ({
    id: current.id,
    threadId: current.threadId,
    position: current.position,
    revision: current.revision,
    author: current.author,
    writtenAt: current.writtenAt,
    ...(current.inheritedFrom === undefined ? {} : { inheritedFrom: current.inheritedFrom }),
    ...(current.scope === undefined ? {} : { scope: current.scope }),
  });

  /** Whether a retired entry was in force when it left, for entries retired before `retiredAs`. */
  const wasInForce = Effect.fn("ThreadRecord.wasInForce")(function* (
    current: Pick<ThreadRecordEntry, "threadId" | "id">,
  ) {
    const [row] = yield* sql<{ payload_json: string }>`
      SELECT payload_json FROM thread_record_revisions
      WHERE thread_id = ${current.threadId} AND entry_id = ${current.id} AND retired = 0
      ORDER BY sequence DESC LIMIT 1
    `;
    if (row === undefined) return false;
    return (yield* decode(row.payload_json)).state === "active";
  }, Effect.mapError(storage));

  const requireUser = (author: Author) =>
    author === "user" ? Effect.void : Effect.fail(new ThreadRecordError({ code: "permission" }));

  /** Agents edit and retire only proposals through the record's own tools. */
  const requireProposalForAgent = (author: Author, current: Pick<ThreadRecordEntry, "state">) =>
    author === "user" || current.state === "proposed"
      ? Effect.void
      : Effect.fail(new ThreadRecordError({ code: "permission" }));

  /**
   * Whether an unedited fork copy gives way: its parent, or an unedited copy it was taken from,
   * is scoped now, so that rule reaches the thread itself or was withdrawn everywhere it reached.
   * Builds before scopes copied scoped entries into forks, and named the root as the parent.
   */
  const givesWay = Effect.fn("ThreadRecord.givesWay")(function* (
    entry: Pick<ThreadRecordEntry, "inheritedFrom" | "revision">,
  ) {
    let link = entry;
    for (let hop = 0; hop < 16; hop++) {
      if (link.inheritedFrom === undefined || link.revision !== 1) return false;
      const [row] = yield* sql<{ payload_json: string }>`
        SELECT payload_json FROM thread_record_revisions
        WHERE thread_id = ${link.inheritedFrom.threadId} AND entry_id = ${link.inheritedFrom.id}
          AND is_current = 1
      `;
      if (row === undefined) return false;
      const parent = yield* decode(row.payload_json);
      if ((parent.scope ?? { kind: "thread" }).kind !== "thread") return true;
      link = parent;
    }
    return false;
  }, Effect.mapError(storage));

  /**
   * An override an agent may change: an entry in force now that ends on its own date, and never a
   * fork copy that gives way, which a new revision would bring back.
   */
  const requireOverrideInForce = Effect.fn("ThreadRecord.requireOverrideInForce")(function* <E>(
    current: Omit<ThreadRecordEntry, "retiredAs" | "overrideChange">,
    nowMs: number,
    beyondThread: Effect.Effect<void, E>,
  ) {
    if (
      current.until === undefined ||
      stateAt(current, nowMs).state !== "active" ||
      (yield* givesWay(current))
    ) {
      return yield* new ThreadRecordError({ code: "permission" });
    }
    // The revision `expectedRevision` named, read in the write's transaction, so a scope the
    // user widened meanwhile is a conflict rather than an unchecked reach.
    if (current.scope !== undefined && current.scope.kind !== "thread") yield* beyondThread;
  });

  /** A thread's own confirmed entries in force, without the copies that give way. */
  const ownInForce = Effect.fn("ThreadRecord.ownInForce")(function* (
    threadId: ThreadId,
    nowMs: number,
  ) {
    const own = (yield* open(threadId, nowMs)).filter(({ state }) => state === "active");
    const kept: Array<ThreadRecordEntry> = [];
    for (const entry of own) if (!(yield* givesWay(entry))) kept.push(entry);
    return kept;
  });

  /** Entries other threads scoped to reach `threadId`, and its own entries in force. */
  const reaching = Effect.fn("ThreadRecord.reaching")(function* (
    threadId: ThreadId,
    nowMs: number,
  ) {
    // Agents write entries too, and none may tell a look at a goal what to find.
    if (isGoalLookThread(threadId)) return [];
    const thread = yield* readScopeThread(sql, threadId).pipe(Effect.mapError(storage));
    if (thread === undefined) return yield* new ThreadRecordError({ code: "not_found" });
    const own = yield* ownInForce(threadId, nowMs);
    const home = yield* threadHome(sql, threadId).pipe(Effect.mapError(storage));
    const others = yield* sql<{ payload_json: string }>`
      SELECT payload_json FROM thread_record_revisions
      WHERE is_current = 1 AND retired = 0 AND thread_id <> ${threadId}
        AND (expires_at_ms IS NULL OR expires_at_ms > ${nowMs})
        AND json_extract(payload_json, '$.state') = 'active'
        AND (
          (json_extract(payload_json, '$.scope.kind') = 'project'
            AND json_extract(payload_json, '$.scope.projectId') = ${thread.project_id})
          OR json_extract(payload_json, '$.scope.kind') = 'everywhere'
        )
        -- Every turn start reads this: look up each source instead of listing all threads.
        AND EXISTS (
          SELECT 1 FROM orchestration_v2_projection_threads AS source
          WHERE source.thread_id = thread_record_revisions.thread_id AND source.deleted_at IS NULL
            -- What the user set for everywhere reaches every profile. What they set for a project, and
            -- an agent's change, stays in its own.
            AND ((json_extract(thread_record_revisions.payload_json, '$.overrideChange') IS NULL
                AND json_extract(thread_record_revisions.payload_json, '$.scope.kind') <> 'project')
              OR json_extract(source.payload_json, '$.homeProfileId') IS ${home ?? null}))
      ORDER BY sequence
    `.pipe(Effect.mapError(storage));
    const received = yield* Effect.forEach(others, ({ payload_json }) => decode(payload_json)).pipe(
      Effect.mapError(storage),
    );
    return [...own, ...received];
  });

  /**
   * The stored form of an instruction the user's own message confirms, or undefined to propose it:
   * its text must be the whole plain message the user typed for this thread's current turn, since
   * a later message may revoke an earlier one. A message already recorded once is never put back
   * in force.
   */
  const confirmedByUser = Effect.fn("ThreadRecord.confirmedByUser")(
    function* (threadId: ThreadId, entry: ThreadRecordDraft, activeCount: number) {
      if (
        !confirmable(entry) ||
        !plainInstruction(entry.text) ||
        activeCount >= THREAD_RECORD_MAX_ENTRIES
      )
        return undefined;
      const messageId = yield* currentUserMessage(threadId, { soleInTurn: true });
      if (messageId === null) return undefined;
      if (entry.source?.kind === "message" && entry.source.messageId !== messageId)
        return undefined;
      const message = yield* deliveredUserMessage(threadId, messageId);
      if (message === null || message.attached || message.text.trim() !== entry.text.trim())
        return undefined;
      const [earlier] = yield* sql`
        SELECT 1 FROM thread_record_revisions
        WHERE thread_id = ${threadId}
          AND json_extract(payload_json, '$.source.messageId') = ${messageId}
        LIMIT 1
      `;
      return earlier === undefined
        ? confirmedDraft(entry, { kind: "message", messageId })
        : undefined;
    },
    Effect.provideService(SqlClient.SqlClient, sql),
    Effect.mapError(storage),
  );

  /**
   * A retry's answer: the entry as its first call committed it, with that call's scope and
   * revision, so later edits are never reported or sent as the retry's. A withdrawn or discarded
   * entry is never shown as still in force or waiting, nor a lapsed one as current.
   */
  const replayed = Effect.fn("ThreadRecord.replayed")(function* (
    original: ThreadRecordEntry,
    revisions: ReadonlyArray<{ readonly payload_json: string; readonly is_current: number }>,
  ) {
    const latest = revisions.find((revision) => revision.is_current === 1);
    const current =
      latest === undefined
        ? original
        : yield* decode(latest.payload_json).pipe(Effect.mapError(storage));
    return stateAt(
      current.state === "retired" ? current : original,
      DateTime.toEpochMillis(yield* DateTime.now),
    );
  });

  const overview = Effect.fn("ThreadRecord.overview")(function* (threadId: ThreadId) {
    const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
    const inForce = yield* reaching(threadId, nowMs);
    const proposed = isGoalLookThread(threadId)
      ? []
      : (yield* open(threadId, nowMs)).filter(({ state }) => state === "proposed");
    return { inForce, proposed };
  });

  const promptRecord = Effect.fn("ThreadRecord.promptRecord")(function* (
    threadId: ThreadId,
    delivered: string | null,
  ) {
    const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
    const inForce = yield* reaching(threadId, nowMs);
    const fingerprint = recordFingerprint(inForce);
    const keyOf = ([source, id, revision]: readonly [string, string, number]) =>
      `${source}\n${id}\n${revision}`;
    const current = new Set(fingerprintKeys(fingerprint).map(keyOf));
    const ended: Array<ThreadRecordEntry> = [];
    const withdrawn: Array<ThreadRecordEntry> = [];
    // A compacted conversation may have seen several revisions of the same rule; it holds the
    // newest it was given, and none once one is in force again.
    const held = new Map<string, readonly [string, string, number]>();
    const stillGiven = new Set<string>();
    for (const key of fingerprintKeys(delivered ?? "")) {
      const entryKey = `${key[0]}\n${key[1]}`;
      if (current.has(keyOf(key))) stillGiven.add(entryKey);
      const newest = held.get(entryKey);
      if (newest === undefined || key[2] > newest[2]) held.set(entryKey, key);
    }
    for (const [entryKey, [source, id, revision]] of held) {
      if (stillGiven.has(entryKey)) continue;
      const [row] = yield* sql<{ payload_json: string }>`
        SELECT payload_json FROM thread_record_revisions
        WHERE thread_id = ${source} AND entry_id = ${id} AND is_current = 1
      `.pipe(Effect.mapError(storage));
      if (row === undefined) continue;
      const entry = yield* decode(row.payload_json).pipe(Effect.mapError(storage));
      const state = stateAt(entry, nowMs).state;
      // Only the user's explicit withdrawal or the end date takes a rule out; an entry still in
      // force, or one rescoped away from this thread, is no withdrawal.
      const isWithdrawn = state === "retired" && entry.retiredAs !== "discarded";
      if (state !== "expired" && !isWithdrawn) continue;
      const given =
        entry.revision === revision
          ? entry
          : yield* sql<{ payload_json: string }>`
              SELECT payload_json FROM thread_record_revisions
              WHERE thread_id = ${source} AND entry_id = ${id}
                AND json_extract(payload_json, '$.revision') = ${revision}
            `.pipe(
              Effect.flatMap(([row]) =>
                row === undefined ? Effect.undefined : decode(row.payload_json),
              ),
              Effect.mapError(storage),
            );
      if (given === undefined) continue;
      // Withdrawing ends every revision, so it is named as the conversation was given it, with
      // the change that withdrew it saying whether an agent ended it.
      if (isWithdrawn) {
        const { overrideChange: _given, ...named } = given;
        withdrawn.push(
          entry.overrideChange === undefined
            ? named
            : { ...named, overrideChange: entry.overrideChange },
        );
        continue;
      }
      // The delivered rule lapsing, through any scope changes since; new wording or dates are a
      // new rule.
      if (sameDraft(draftFields(given), draftFields(entry))) ended.push(entry);
    }
    return { ...renderRecordDelivery({ inForce, ended, withdrawn }), fingerprint };
  });

  const notePromptDelivery = Effect.fn("ThreadRecord.notePromptDelivery")(function* (
    { providerThreadId, nativeThreadId }: PromptDeliveryKey,
    throughCompaction: number,
    fingerprint: string,
  ) {
    yield* sql`
      INSERT INTO thread_record_prompt_deliveries
        (provider_thread_id, native_thread_id, compaction_ordinal, record_fingerprint)
      VALUES (${providerThreadId}, ${nativeThreadId}, ${throughCompaction}, ${fingerprint})
      ON CONFLICT (provider_thread_id, native_thread_id) DO UPDATE SET
        compaction_ordinal = MAX(COALESCE(compaction_ordinal, 0), excluded.compaction_ordinal),
        record_fingerprint = excluded.record_fingerprint
    `;
  }, Effect.mapError(storage));

  const store = ThreadRecord.of({
    promptRecord,
    changes: Stream.fromPubSub(written),
    draftThreads: sql<{ thread_id: ThreadId }>`
      SELECT DISTINCT thread_id FROM thread_record_revisions
      WHERE is_current = 1 AND retired = 0 AND json_extract(payload_json, '$.state') = 'proposed'
      UNION
      SELECT thread_id FROM orchestration_v2_projection_threads
      WHERE deleted_at IS NULL AND json_extract(payload_json, '$.recordDraftCount') > 0
    `.pipe(
      Effect.map((rows) => rows.map((row) => row.thread_id)),
      Effect.mapError(storage),
      Effect.withSpan("ThreadRecord.draftThreads"),
    ),
    promptDeliveryState: Effect.fn("ThreadRecord.promptDeliveryState")(function* ({
      providerThreadId,
      nativeThreadId,
      threadId,
      replayCompactions,
    }) {
      const [row] = yield* sql<{
        covered: number | null;
        latest: number;
        guidance_covered: number | null;
        guidance_digest: string | null;
        record_fingerprint: string | null;
      }>`
          SELECT
            delivered.compaction_ordinal AS covered,
            delivered.channel_guidance_ordinal AS guidance_covered,
            delivered.channel_guidance_digest AS guidance_digest,
            delivered.record_fingerprint,
            CASE WHEN ${replayCompactions ? 1 : 0} = 1 THEN COALESCE((
              SELECT MAX(ordinal) FROM orchestration_v2_projection_turn_items
              WHERE thread_id = ${threadId} AND provider_thread_id = ${providerThreadId}
                AND type = 'compaction' AND status = 'completed'
            ), 0) ELSE 0 END AS latest
          FROM (SELECT 1) LEFT JOIN thread_record_prompt_deliveries AS delivered
            ON delivered.provider_thread_id = ${providerThreadId}
            AND delivered.native_thread_id = ${nativeThreadId}
        `;
      return {
        covered: row!.covered,
        latest: row!.latest,
        guidanceCovered: row!.guidance_covered,
        guidanceDigest: row!.guidance_digest,
        recordFingerprint: row!.record_fingerprint,
      };
    }, Effect.mapError(storage)),
    notePromptDelivery,
    noteGuidanceDelivery: Effect.fn("ThreadRecord.noteGuidanceDelivery")(function* (
      { providerThreadId, nativeThreadId },
      throughCompaction,
      digest,
    ) {
      yield* sql`
          INSERT INTO thread_record_prompt_deliveries
            (provider_thread_id, native_thread_id, channel_guidance_ordinal, channel_guidance_digest)
          VALUES (${providerThreadId}, ${nativeThreadId}, ${throughCompaction}, ${digest})
          ON CONFLICT (provider_thread_id, native_thread_id) DO UPDATE SET
            channel_guidance_ordinal =
              MAX(COALESCE(channel_guidance_ordinal, 0), excluded.channel_guidance_ordinal),
            channel_guidance_digest = excluded.channel_guidance_digest
        `;
    }, Effect.mapError(storage)),
    resetPromptDelivery: Effect.fn("ThreadRecord.resetPromptDelivery")(function* ({
      providerThreadId,
      nativeThreadId,
    }) {
      // Before fingerprints, the ordinal is the only evidence that a conversation received
      // a record. Keep it until the next prompt can replay or explicitly clear that record.
      yield* sql`
        UPDATE thread_record_prompt_deliveries
        SET compaction_ordinal = CASE WHEN record_fingerprint IS NULL THEN compaction_ordinal END,
            channel_guidance_ordinal = NULL
        WHERE provider_thread_id = ${providerThreadId} AND native_thread_id = ${nativeThreadId}
      `;
    }, Effect.mapError(storage)),
    snapshotFork: Effect.fn("ThreadRecord.snapshotFork")(function* ({
      sourceThreadId,
      targetThreadId,
    }) {
      if (sourceThreadId === targetThreadId) return;
      const inserted = yield* sql`
        INSERT OR IGNORE INTO thread_record_inheritance (thread_id)
        SELECT target.thread_id FROM orchestration_v2_projection_threads AS target
        JOIN orchestration_v2_projection_threads AS source ON source.thread_id = ${sourceThreadId}
        WHERE target.thread_id = ${targetThreadId} AND source.project_id = target.project_id
          AND json_extract(target.payload_json, '$.lineage.sideChat') IS NOT 1
          AND json_extract(target.payload_json, '$.lineage.contextArchive') IS NULL
        RETURNING thread_id
      `.pipe(Effect.mapError(storage));
      if (inserted.length === 0) return;
      const forkAt = DateTime.toEpochMillis(yield* DateTime.now);
      // A scoped entry, or a copy giving way to one, reaches the fork by scope; a copy would
      // deliver it twice.
      const confirmed = (yield* ownInForce(sourceThreadId, forkAt)).filter(
        (entry) => (entry.scope ?? { kind: "thread" }).kind === "thread",
      );
      // A copy is no agent's change, so it never shows as one to undo.
      for (const [index, { overrideChange: _change, ...entry }] of confirmed.entries()) {
        yield* insertRevision(
          {
            ...entry,
            id: NodeCrypto.randomUUID(),
            position: index + 1,
            revision: 1,
            threadId: targetThreadId,
            // The immediate parent, so a copy follows its own source's edits and scope.
            inheritedFrom: { threadId: entry.threadId, id: entry.id },
          },
          forkAt,
        );
      }
    }),
    read: Effect.fn("ThreadRecord.read")(function* ({
      threadId,
      history,
      after = 0,
      view,
      search,
    }) {
      yield* requireThread(threadId);
      const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
      if (view === "pending-count") {
        const [row] = yield* sql<{ count: number }>`
          SELECT count(*) AS count FROM thread_record_revisions
          WHERE thread_id = ${threadId} AND is_current = 1 AND retired = 0
            AND (expires_at_ms IS NULL OR expires_at_ms > ${nowMs})
            AND json_extract(payload_json, '$.state') = 'proposed'
        `.pipe(Effect.mapError(storage));
        return { entries: [], next: null, pendingCount: row?.count ?? 0 };
      }
      const cursor = history === true ? sql`sequence` : sql`position`;
      const current = history === true ? sql`1 = 1` : sql`is_current = 1`;
      const states = {
        current: sql`retired = 0 AND (expires_at_ms IS NULL OR expires_at_ms > ${nowMs})`,
        expired: sql`retired = 0 AND expires_at_ms <= ${nowMs}`,
        retired: sql`retired = 1`,
      };
      const matches =
        search === undefined
          ? sql`1 = 1`
          : sql`instr(lower(json_extract(payload_json, '$.label') || char(10)
            || json_extract(payload_json, '$.text') || char(10)
            || json_extract(payload_json, '$.appliesTo')), lower(${search})) > 0`;
      const rows = yield* sql<{ cursor: number; payload_json: string }>`
        SELECT ${cursor} AS cursor, payload_json FROM thread_record_revisions
        WHERE thread_id = ${threadId} AND ${current} AND ${cursor} > ${after}
          AND ${view === undefined ? sql`1 = 1` : states[view]} AND ${matches}
        ORDER BY ${cursor} LIMIT ${pageSize + 1}
      `.pipe(Effect.mapError(storage));
      const entries = yield* Effect.forEach(rows.slice(0, pageSize), ({ payload_json }) =>
        decode(payload_json).pipe(Effect.map((entry) => stateAt(entry, nowMs))),
      ).pipe(Effect.mapError(storage));
      return {
        entries,
        next: rows.length > pageSize ? rows[pageSize - 1]!.cursor : null,
        ...(view === undefined
          ? {}
          : {
              entryEstimates: Object.fromEntries(
                entries.map((entry) => [entry.id, estimateRecordEntryTokens(entry)]),
              ),
            }),
      };
    }),
    add: Effect.fn("ThreadRecord.add")(
      function* ({ threadId, id, entry }, author, placement) {
        yield* requireThread(threadId);
        const requested = placement?.scope ?? { kind: "thread" as const };
        if (requested.kind !== "thread" && (author !== "user" || entry.until === undefined))
          return yield* new ThreadRecordError({ code: "scope" });
        // A retry answers with what the first call committed, whatever its scope reaches now.
        if (id !== undefined) {
          const revisions = yield* sql<{ payload_json: string; is_current: number }>`
            SELECT payload_json, is_current FROM thread_record_revisions
            WHERE thread_id = ${threadId} AND entry_id = ${id} ORDER BY sequence
          `.pipe(Effect.mapError(storage));
          const [existing] = revisions;
          if (existing !== undefined) {
            const original = yield* decode(existing.payload_json).pipe(Effect.mapError(storage));
            if (
              original.inheritedFrom === undefined &&
              original.author === author &&
              sameScope(original.scope ?? { kind: "thread" }, requested) &&
              (sameDraft(draftFields(original), draftFields(entry)) ||
                (original.state !== "proposed" &&
                  confirmable(entry) &&
                  sameRequest(original, confirmedDraft(entry))))
            ) {
              return yield* replayed(original, revisions);
            }
            return yield* new ThreadRecordError({ code: "conflict" });
          }
        }
        let scope: DecisionScope | undefined;
        if (requested.kind !== "thread") {
          const thread = yield* readScopeThread(sql, threadId).pipe(Effect.mapError(storage));
          if (thread === undefined) return yield* new ThreadRecordError({ code: "not_found" });
          const options = yield* scopeOptionsQuery(sql, thread).pipe(Effect.mapError(storage));
          const chosen = chooseScope(options, { kind: "thread" }, requested, placement?.widening);
          if (typeof chosen === "string") return yield* new ThreadRecordError({ code: chosen });
          scope = chosen;
        }
        let confirmed: ThreadRecordDraft | undefined;
        if (author === "agent") {
          // One card per request: the same entry already waiting, or in force for this thread
          // from its own record or another thread's scope, is the agent's answer. Retired and
          // expired entries never count, so a user asking again gets a new card.
          const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
          const current = yield* open(threadId, nowMs);
          const waiting = current.filter(({ state }) => state === "proposed");
          const same = [...waiting, ...(yield* reaching(threadId, nowMs))].find(
            (existing) =>
              sameRequest(existing, entry) ||
              (existing.state === "active" &&
                confirmable(entry) &&
                sameRequest(existing, confirmedDraft(entry))),
          );
          if (same !== undefined) return same;
          confirmed = yield* confirmedByUser(
            threadId,
            entry,
            current.filter(({ state }) => state === "active").length,
          );
        }
        const [last] = yield* sql<{ position: number }>`
          SELECT position FROM thread_record_revisions WHERE thread_id = ${threadId} AND is_current = 1
          ORDER BY position DESC LIMIT 1
        `.pipe(Effect.mapError(storage));
        const now = yield* DateTime.now;
        return yield* save(
          {
            ...(confirmed ?? draftFields(entry)),
            id: id ?? NodeCrypto.randomUUID(),
            threadId,
            revision: 1,
            position: (last?.position ?? 0) + 1,
            author,
            writtenAt: DateTime.formatIso(now),
            state: author === "user" || confirmed !== undefined ? "active" : "proposed",
            ...(scope === undefined ? {} : { scope }),
          },
          DateTime.toEpochMillis(now),
        );
      },
      (effect) =>
        sql.withTransaction(effect).pipe(Effect.catchTags({ SqlError: storage }), announce),
    ),
    revise: Effect.fn("ThreadRecord.revise")((input, author) =>
      mutate(input, author, (current) =>
        requireProposalForAgent(author, current).pipe(
          Effect.as({
            ...draftFields(input.entry),
            ...kept(current),
            state: author === "user" ? ("active" as const) : ("proposed" as const),
          }),
        ),
      ),
    ),
    retire: Effect.fn("ThreadRecord.retire")((input, author) =>
      mutate(input, author, (current, retiredAs) =>
        requireProposalForAgent(author, current).pipe(
          Effect.as({
            ...current,
            state: "retired" as const,
            // Retiring again keeps how it first left the record.
            retiredAs:
              current.state === "retired"
                ? (retiredAs ?? "withdrawn")
                : current.state === "proposed"
                  ? ("discarded" as const)
                  : ("withdrawn" as const),
          }),
        ),
      ),
    ),
    restore: Effect.fn("ThreadRecord.restore")((input, author) =>
      mutate(input, author, (current, retiredAs, nowMs) =>
        Effect.gen(function* () {
          yield* requireUser(author);
          const withdrawn =
            current.state === "retired" &&
            (retiredAs === "withdrawn" ||
              (retiredAs === undefined && (yield* wasInForce(current))));
          const expiresAt = expiry(current);
          if (!withdrawn || (expiresAt !== null && expiresAt <= nowMs)) {
            return yield* new ThreadRecordError({ code: "restore" });
          }
          return { ...current, state: "active" as const };
        }),
      ),
    ),
    rescope: Effect.fn("ThreadRecord.rescope")((input, author) =>
      mutate(input, author, (current, _retiredAs, nowMs) =>
        Effect.gen(function* () {
          yield* requireUser(author);
          if (stateAt({ ...current }, nowMs).state !== "active") {
            return yield* new ThreadRecordError({ code: "scope" });
          }
          const thread = yield* readScopeThread(sql, current.threadId).pipe(
            Effect.mapError(storage),
          );
          if (thread === undefined) return yield* new ThreadRecordError({ code: "not_found" });
          const from = current.scope ?? { kind: "thread" as const };
          if (sameScope(from, input.scope)) return yield* new ThreadRecordError({ code: "scope" });
          const options = yield* scopeOptionsQuery(sql, thread).pipe(Effect.mapError(storage));
          const scope = chooseScope(options, from, input.scope, input.widening);
          if (typeof scope === "string") return yield* new ThreadRecordError({ code: scope });
          const { scope: _previous, ...unscoped } = current;
          return { ...unscoped, ...(scope.kind === "thread" ? {} : { scope }) };
        }),
      ),
    ),
    applyOverride: Effect.fn("ThreadRecord.applyOverride")(
      function* <E>(
        { threadId, id, override, scope: reach, reason }: ThreadRecordOverrideApplyInput,
        actor: ThreadId,
        beyondThread: Effect.Effect<void, E>,
      ) {
        yield* requireThread(threadId);
        const thread = yield* readScopeThread(sql, threadId).pipe(Effect.mapError(storage));
        if (thread === undefined) return yield* new ThreadRecordError({ code: "not_found" });
        const draft = overrideFields(override, { kind: "decision" });
        let scope: DecisionScope | undefined;
        if (reach === "project" || reach === "everywhere") {
          yield* beyondThread;
          const options = yield* scopeOptionsQuery(sql, thread).pipe(Effect.mapError(storage));
          scope = options.find((option) => option.scope.kind === reach)?.scope;
          if (scope === undefined) return yield* new ThreadRecordError({ code: "scope" });
        }
        const sameOverride = (entry: ThreadRecordEntry) =>
          sameDraft(draftFields(entry), draft) &&
          sameScope(entry.scope ?? { kind: "thread" }, scope ?? { kind: "thread" });
        const now = yield* DateTime.now;
        const nowMs = DateTime.toEpochMillis(now);
        if (id !== undefined) {
          const revisions = yield* sql<{ payload_json: string; is_current: number }>`
            SELECT payload_json, is_current FROM thread_record_revisions
            WHERE thread_id = ${threadId} AND entry_id = ${id} ORDER BY sequence
          `.pipe(Effect.mapError(storage));
          if (revisions[0] !== undefined) {
            const first = yield* decode(revisions[0].payload_json).pipe(Effect.mapError(storage));
            if (first.overrideChange?.action !== "applied" || !sameOverride(first)) {
              return yield* new ThreadRecordError({ code: "conflict" });
            }
            return yield* replayed(first, revisions);
          }
        }
        // The same override already in force here is the answer to a retry without its id.
        const same = (yield* ownInForce(threadId, nowMs)).find(sameOverride);
        if (same !== undefined) return same;
        const [last] = yield* sql<{ position: number }>`
          SELECT position FROM thread_record_revisions WHERE thread_id = ${threadId} AND is_current = 1
          ORDER BY position DESC LIMIT 1
        `.pipe(Effect.mapError(storage));
        return yield* save(
          {
            ...draft,
            id: id ?? NodeCrypto.randomUUID(),
            threadId,
            revision: 1,
            position: (last?.position ?? 0) + 1,
            author: "agent",
            writtenAt: DateTime.formatIso(now),
            state: "active",
            ...(scope === undefined ? {} : { scope }),
            overrideChange: { action: "applied", reason, actorThreadId: actor },
          },
          nowMs,
        );
      },
      (effect) =>
        sql.withTransaction(effect).pipe(
          Effect.mapError((error) => (SqlError.isSqlError(error) ? storage(error) : error)),
          publishOverride,
        ),
    ),
    updateOverride: Effect.fn("ThreadRecord.updateOverride")(
      <E>(
        { override, reason, ...input }: ThreadRecordOverrideUpdateInput,
        actor: ThreadId,
        beyondThread: Effect.Effect<void, E>,
      ) =>
        mutate(
          input,
          "agent",
          (current, _retiredAs, nowMs) =>
            requireOverrideInForce(current, nowMs, beyondThread).pipe(
              Effect.as({
                ...overrideFields(override, current),
                ...kept(current),
                state: "active" as const,
                overrideChange: { action: "updated" as const, reason, actorThreadId: actor },
              }),
            ),
          publishOverride,
        ),
    ),
    endOverride: Effect.fn("ThreadRecord.endOverride")(
      <E>(
        { reason, ...input }: ThreadRecordOverrideEndInput,
        actor: ThreadId,
        beyondThread: Effect.Effect<void, E>,
      ) =>
        mutate(
          input,
          "agent",
          (current, _retiredAs, nowMs) =>
            requireOverrideInForce(current, nowMs, beyondThread).pipe(
              Effect.as({
                ...current,
                state: "retired" as const,
                retiredAs: "withdrawn" as const,
                overrideChange: { action: "ended" as const, reason, actorThreadId: actor },
              }),
            ),
          publishOverride,
        ),
    ),
    runningThreadsReached: Effect.fn("ThreadRecord.runningThreadsReached")(function* ({
      threadId,
      scope = { kind: "thread" },
      overrideChange,
    }) {
      const running = yield* sql<{ readonly threadId: ThreadId; readonly projectId: ProjectId }>`
        SELECT thread.thread_id AS "threadId", thread.project_id AS "projectId"
        FROM orchestration_v2_projection_threads AS thread
        WHERE thread.deleted_at IS NULL AND thread.archived_at IS NULL
          AND EXISTS (
            SELECT 1 FROM orchestration_v2_projection_runs AS run
            WHERE run.thread_id = thread.thread_id AND run.status = 'running')
          AND ${
            scope.kind === "thread"
              ? sql`thread.thread_id = ${threadId}`
              : scope.kind === "project"
                ? sql`thread.project_id = ${scope.projectId}`
                : sql`1 = 1`
          }
          AND ${
            overrideChange === undefined && scope.kind !== "project"
              ? sql`1 = 1`
              : sql`json_extract(thread.payload_json, '$.homeProfileId') IS (
                  SELECT json_extract(payload_json, '$.homeProfileId')
                  FROM orchestration_v2_projection_threads WHERE thread_id = ${threadId})`
          }
        ORDER BY thread.thread_id
      `.pipe(Effect.mapError(storage));
      return running.filter((thread) => !isGoalLookThread(thread.threadId));
    }),
    activity: Effect.fn("ThreadRecord.activity")(function* ({ threadId, before, pendingOnly }) {
      const thread = yield* readScopeThread(sql, threadId).pipe(Effect.mapError(storage));
      if (thread === undefined) return yield* new ThreadRecordError({ code: "not_found" });
      const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
      const reaches = (revision: "changed" | "latest" | "previous") => {
        const payload = sql.literal(`${revision}.payload_json`);
        return sql`(json_extract(${payload}, '$.scope.kind') = 'everywhere'
          OR (json_extract(${payload}, '$.scope.kind') = 'project'
            AND json_extract(${payload}, '$.scope.projectId') = ${thread.project_id}))`;
      };
      // This thread holds the entry or its agent made the change; otherwise both the change and the
      // entry now must reach it, so a rule kept to another thread, then or since, never shows.
      const concernsHere = sql`(changed.thread_id = ${threadId}
        OR json_extract(changed.payload_json, '$.overrideChange.actorThreadId') = ${threadId})`;
      const activityFilter =
        pendingOnly === true
          ? sql`coalesce(changed.payload_json -> 'overrideChange' ->> 'actorThreadId',
            changed.thread_id) = ${threadId}
          AND EXISTS (
            SELECT 1 FROM notifications AS alert
            WHERE alert.id = ${OVERRIDE_NOTIFICATION_PREFIX} || json_array(
              changed.thread_id, changed.entry_id, changed.payload_json ->> 'revision')
              AND alert.read_at IS NULL
          )`
          : sql`(${concernsHere} OR (${reaches("changed")} AND ${reaches("latest")}))`;
      // The overrideChange.action filter must match thread_record_override_activity_idx exactly, or
      // a page scans every revision.
      const rows = yield* sql<{
        sequence: number;
        entry_json: string;
        before_json: string | null;
        current_json: string;
        thread_title: string;
        actor_title: string | null;
      }>`
        SELECT changed.sequence, changed.payload_json AS entry_json,
          previous.payload_json AS before_json, latest.payload_json AS current_json,
          holder.title AS thread_title, actor.title AS actor_title
        FROM thread_record_revisions AS changed
        JOIN orchestration_v2_projection_threads AS holder
          ON holder.thread_id = changed.thread_id AND holder.deleted_at IS NULL
        JOIN thread_record_revisions AS latest
          ON latest.thread_id = changed.thread_id AND latest.entry_id = changed.entry_id
          AND latest.is_current = 1
        LEFT JOIN thread_record_revisions AS previous
          ON previous.thread_id = changed.thread_id AND previous.entry_id = changed.entry_id
          AND previous.sequence = (
            SELECT MAX(sequence) FROM thread_record_revisions
            WHERE thread_id = changed.thread_id AND entry_id = changed.entry_id
              AND sequence < changed.sequence)
          AND (${concernsHere} OR ${reaches("previous")})
        LEFT JOIN orchestration_v2_projection_threads AS actor
          ON actor.thread_id = json_extract(changed.payload_json, '$.overrideChange.actorThreadId')
          AND actor.deleted_at IS NULL
        WHERE changed.sequence < ${before ?? Number.MAX_SAFE_INTEGER}
          AND json_extract(changed.payload_json, '$.overrideChange.action') IS NOT NULL
          AND ${activityFilter}
        ORDER BY changed.sequence DESC LIMIT ${activityPageSize + 1}
      `.pipe(Effect.mapError(storage));
      const decodeAt = (json: string) =>
        decode(json).pipe(
          Effect.map((found) => stateAt(found, nowMs)),
          Effect.mapError(storage),
        );
      const items = yield* Effect.forEach(rows.slice(0, activityPageSize), (row) =>
        Effect.gen(function* () {
          const previous = row.before_json === null ? undefined : yield* decodeAt(row.before_json);
          return {
            sequence: row.sequence,
            entry: yield* decodeAt(row.entry_json),
            ...(previous === undefined ? {} : { before: previous }),
            current: yield* decodeAt(row.current_json),
            threadTitle: row.thread_title,
            ...(row.actor_title === null ? {} : { actorThreadTitle: row.actor_title }),
          };
        }),
      );
      return {
        items,
        next: rows.length > activityPageSize ? rows[activityPageSize - 1]!.sequence : null,
        ...(pendingOnly === true ? { pendingOnly: true } : {}),
      };
    }),
    overview,
    preview: Effect.fn("ThreadRecord.preview")(function* (threadId) {
      const delivered = renderThreadRecord((yield* overview(threadId)).inForce);
      return {
        ...delivered,
        budget: { maxTokens: THREAD_RECORD_MAX_TOKENS, estimatedTokens: delivered.estimatedTokens },
      };
    }),
    compactionRestore: Effect.fn("ThreadRecord.compactionRestore")(function* (threadId, { check }) {
      const { inForce, proposed } = yield* overview(threadId);
      return {
        text: renderCompactionRestore([...inForce, ...proposed], check),
        fingerprint: recordFingerprint(inForce),
      };
    }),
    noteRestoreDelivery: Effect.fn("ThreadRecord.noteRestoreDelivery")(
      function* ({ providerThreadId, nativeThreadId }, fingerprint) {
        const [row] = yield* sql<{ covered: number | null; delivered: string | null }>`
          SELECT compaction_ordinal AS covered, record_fingerprint AS delivered
          FROM thread_record_prompt_deliveries
          WHERE provider_thread_id = ${providerThreadId} AND native_thread_id = ${nativeThreadId}
        `;
        if (row !== undefined && row.covered !== null && row.delivered === null) return;
        const held = mergeFingerprints(row?.delivered ?? "", fingerprint);
        // A new row covers no compaction yet; an existing one keeps the compactions its turns
        // acknowledged.
        yield* sql`
          INSERT INTO thread_record_prompt_deliveries
            (provider_thread_id, native_thread_id, compaction_ordinal, record_fingerprint)
          VALUES (${providerThreadId}, ${nativeThreadId}, 0, ${held})
          ON CONFLICT (provider_thread_id, native_thread_id) DO UPDATE SET
            record_fingerprint = excluded.record_fingerprint
        `;
      },
      (effect) => sql.withTransaction(effect).pipe(Effect.mapError(storage)),
    ),
  });
  const notFound = () => new ThreadRecordError({ code: "not_found" });
  return makeStoreReads(sql, storage, notFound).declareStore(store, {
    forServer: ["draftThreads"],
    ofNobody: [
      "changes",
      "snapshotFork",
      "noteRestoreDelivery",
      "notePromptDelivery",
      "noteGuidanceDelivery",
      "resetPromptDelivery",
    ],
  });
});

export const layer = Layer.effect(ThreadRecord, make).pipe(
  Layer.provide(Notifications.layer.pipe(Layer.provide(EffectNodeCrypto.layer))),
);
