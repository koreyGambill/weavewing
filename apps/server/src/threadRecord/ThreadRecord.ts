// @effect-diagnostics-next-line nodeBuiltinImport:off -- UUIDs identify record entries across revisions.
import * as NodeCrypto from "node:crypto";
import {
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

import {
  estimateRecordEntryTokens,
  renderCompactionRestore,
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
    readonly add: (
      input: ThreadRecordAddInput,
      author: Author,
    ) => Effect.Effect<ThreadRecordEntry, ThreadRecordError>;
    readonly revise: (
      input: ThreadRecordReviseInput,
      author: Author,
    ) => Effect.Effect<ThreadRecordEntry, ThreadRecordError>;
    readonly retire: (
      input: ThreadRecordRetireInput,
      author: Author,
    ) => Effect.Effect<ThreadRecordEntry, ThreadRecordError>;
    /** The model-facing text as of now, with each entry's contribution to its estimated cost. */
    readonly preview: (threadId: ThreadId) => Effect.Effect<ThreadRecordPreview, ThreadRecordError>;
    /**
     * The text a provider's compaction hook delivers: the confirmed record and, with `check`, a
     * request to propose standing instructions the summary kept but the record lacks.
     */
    readonly compactionRestore: (
      threadId: ThreadId,
      options: { readonly check: boolean },
    ) => Effect.Effect<string, ThreadRecordError>;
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
      },
      ThreadRecordError
    >;
    /** Threads whose entries an add, revision or retirement changed, after it commits. */
    readonly changes: Stream.Stream<ThreadId>;
    /** Threads holding live proposals, or whose thread row still counts some. */
    readonly draftThreads: Effect.Effect<ReadonlyArray<ThreadId>, ThreadRecordError>;
    /** Acknowledge only the compactions known before the accepted prompt. */
    readonly notePromptDelivery: (
      key: PromptDeliveryKey,
      throughCompaction: number,
    ) => Effect.Effect<void, ThreadRecordError>;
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
const encode = Schema.encodeEffect(Schema.fromJsonString(ThreadRecordEntry));
const decode = Schema.decodeEffect(Schema.fromJsonString(ThreadRecordEntry));
const sameDraft = Schema.toEquivalence(ThreadRecordDraft);
const storage = (cause: unknown) => new ThreadRecordError({ code: "storage", cause });
const expiry = (entry: ThreadRecordDraft) =>
  entry.until === undefined ? null : Date.parse(entry.until);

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
  const announce = <A extends { readonly threadId: ThreadId }, E, R>(
    effect: Effect.Effect<A, E, R>,
  ) => effect.pipe(Effect.tap((entry) => PubSub.publish(written, entry.threadId)));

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

  const requireThread = Effect.fn("ThreadRecord.requireThread")(function* (threadId: ThreadId) {
    const [thread] = yield* sql`
      SELECT thread_id FROM orchestration_v2_projection_threads
      WHERE thread_id = ${threadId} AND deleted_at IS NULL
    `.pipe(Effect.mapError(storage));
    if (thread === undefined) return yield* new ThreadRecordError({ code: "not_found" });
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
    if (entry.state !== "retired") {
      if (renderThreadRecord([entry]).estimatedTokens > THREAD_RECORD_MAX_TOKENS) {
        return yield* new ThreadRecordError({ code: "limit", limit: "entry-tokens" });
      }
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
      } else if (renderThreadRecord(entries).estimatedTokens > THREAD_RECORD_MAX_TOKENS) {
        return yield* new ThreadRecordError({ code: "limit", limit: "confirmed-tokens" });
      }
    }
    if (entry.revision > 1) {
      yield* sql`
        UPDATE thread_record_revisions SET is_current = 0
        WHERE thread_id = ${entry.threadId} AND entry_id = ${entry.id} AND is_current = 1
      `.pipe(Effect.mapError(storage));
    }
    yield* insertRevision(entry, nowMs);
    return stateAt(entry, nowMs);
  });

  const change = Effect.fn("ThreadRecord.change")(
    function* (input: ThreadRecordRetireInput, author: Author, draft?: ThreadRecordDraft) {
      yield* requireThread(input.threadId);
      const [row] = yield* sql<{ payload_json: string }>`
        SELECT payload_json FROM thread_record_revisions
        WHERE thread_id = ${input.threadId} AND entry_id = ${input.id} AND is_current = 1
      `.pipe(Effect.mapError(storage));
      if (row === undefined) return yield* new ThreadRecordError({ code: "not_found" });
      const current = yield* decode(row.payload_json).pipe(Effect.mapError(storage));
      if (current.revision !== input.expectedRevision) {
        return yield* new ThreadRecordError({ code: "conflict" });
      }
      if (author === "agent" && current.state !== "proposed") {
        return yield* new ThreadRecordError({ code: "permission" });
      }
      const now = yield* DateTime.now;
      return yield* save(
        {
          ...(draft ?? current),
          id: current.id,
          threadId: current.threadId,
          position: current.position,
          ...(current.inheritedFrom === undefined ? {} : { inheritedFrom: current.inheritedFrom }),
          revision: current.revision + 1,
          writtenAt: DateTime.formatIso(now),
          author,
          state: draft === undefined ? "retired" : author === "user" ? "active" : "proposed",
        },
        DateTime.toEpochMillis(now),
      );
    },
    (effect) => sql.withTransaction(effect).pipe(Effect.catchTags({ SqlError: storage }), announce),
  );

  return ThreadRecord.of({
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
      }>`
          SELECT
            delivered.compaction_ordinal AS covered,
            delivered.channel_guidance_ordinal AS guidance_covered,
            delivered.channel_guidance_digest AS guidance_digest,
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
      };
    }, Effect.mapError(storage)),
    notePromptDelivery: Effect.fn("ThreadRecord.notePromptDelivery")(function* (
      { providerThreadId, nativeThreadId },
      throughCompaction,
    ) {
      yield* sql`
          INSERT INTO thread_record_prompt_deliveries (provider_thread_id, native_thread_id, compaction_ordinal)
          VALUES (${providerThreadId}, ${nativeThreadId}, ${throughCompaction})
          ON CONFLICT (provider_thread_id, native_thread_id) DO UPDATE SET
            compaction_ordinal = MAX(COALESCE(compaction_ordinal, 0), excluded.compaction_ordinal)
        `;
    }, Effect.mapError(storage)),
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
      yield* sql`
        UPDATE thread_record_prompt_deliveries
        SET compaction_ordinal = NULL, channel_guidance_ordinal = NULL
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
      const confirmed = (yield* open(sourceThreadId, forkAt)).filter(
        (entry) => entry.state === "active",
      );
      for (const [index, entry] of confirmed.entries()) {
        yield* insertRevision(
          {
            ...entry,
            id: NodeCrypto.randomUUID(),
            position: index + 1,
            revision: 1,
            threadId: targetThreadId,
            inheritedFrom: entry.inheritedFrom ?? { threadId: entry.threadId, id: entry.id },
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
      function* ({ threadId, id, entry }, author) {
        yield* requireThread(threadId);
        if (id !== undefined) {
          const [existing] = yield* sql<{ payload_json: string }>`
            SELECT payload_json FROM thread_record_revisions
            WHERE thread_id = ${threadId} AND entry_id = ${id} ORDER BY sequence LIMIT 1
          `.pipe(Effect.mapError(storage));
          if (existing !== undefined) {
            const original = yield* decode(existing.payload_json).pipe(Effect.mapError(storage));
            if (
              original.inheritedFrom === undefined &&
              original.author === author &&
              sameDraft(original, entry)
            ) {
              return original;
            }
            return yield* new ThreadRecordError({ code: "conflict" });
          }
        }
        const [last] = yield* sql<{ position: number }>`
          SELECT position FROM thread_record_revisions WHERE thread_id = ${threadId} AND is_current = 1
          ORDER BY position DESC LIMIT 1
        `.pipe(Effect.mapError(storage));
        const now = yield* DateTime.now;
        return yield* save(
          {
            ...entry,
            id: id ?? NodeCrypto.randomUUID(),
            threadId,
            revision: 1,
            position: (last?.position ?? 0) + 1,
            author,
            writtenAt: DateTime.formatIso(now),
            state: author === "user" ? "active" : "proposed",
          },
          DateTime.toEpochMillis(now),
        );
      },
      (effect) =>
        sql.withTransaction(effect).pipe(Effect.catchTags({ SqlError: storage }), announce),
    ),
    revise: Effect.fn("ThreadRecord.revise")((input, author) => change(input, author, input.entry)),
    retire: Effect.fn("ThreadRecord.retire")((input, author) => change(input, author)),
    preview: Effect.fn("ThreadRecord.preview")(function* (threadId) {
      yield* requireThread(threadId);
      const entries = yield* open(threadId, DateTime.toEpochMillis(yield* DateTime.now));
      const delivered = renderThreadRecord(entries.filter(({ state }) => state === "active"));
      return {
        ...delivered,
        budget: { maxTokens: THREAD_RECORD_MAX_TOKENS, estimatedTokens: delivered.estimatedTokens },
      };
    }),
    compactionRestore: Effect.fn("ThreadRecord.compactionRestore")(function* (threadId, { check }) {
      yield* requireThread(threadId);
      const entries = yield* open(threadId, DateTime.toEpochMillis(yield* DateTime.now));
      return renderCompactionRestore(entries, check);
    }),
  });
});

export const layer = Layer.effect(ThreadRecord, make);
