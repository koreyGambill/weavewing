import { OrchestrationV2AppThreadJson, type ThreadId } from "@weave/contracts";
import * as NodeSqliteClient from "@weave/shared/nodeSqliteClient";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as SqlClient from "effect/sql/SqlClient";
import type * as Statement from "effect/sql/Statement";

import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as ServerConfig from "../config.ts";
import { isProviderLogOfThread } from "../provider/EventNdjsonLogger.ts";
import { forkParked } from "../serverActivation.ts";
import { annotationPath } from "../threadWorkspace/ThreadMarks.ts";
import { threadWorkspaceFile } from "../threadWorkspace/ThreadWorkspace.ts";
import * as KeptSpend from "./keptSpend.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import { removeAttachmentFiles } from "./ResourceCleanupService.ts";
import { isAwaitedByCopy, lastRunsShown } from "./shownByLiveForks.ts";
import { THREAD_ERASURE } from "./threadErasure.ts";

const BATCH_SIZE = 200;
/** Whoever else writes waits for a batch, so each is as large as fits into this. */
const BATCH_MILLIS = 20;
const SEARCH_MERGE_PAGES = 64;
/**
 * A larger database keeps its search index as it is. SQLite rewrites all places of one fragment at
 * once, and with that many messages everybody who writes would wait for seconds.
 */
const SEARCH_REWRITE_MAX_BYTES = 10 * 1024 ** 3;
/** What SQLite uses while nobody has chosen. */
const SEARCH_AUTOMERGE = 4;
/**
 * What the database still owes after erasing. Its `last_sequence` is 1 if a person's thread is
 * among those whose words the search index holds.
 */
const SEARCH_OWED = "erased-words-in-search";
const LOG_OWED = "erased-words-in-log";
/** When the index was last rewritten. That writes about its whole size, so once a day is enough. */
const SEARCH_CLEANED = "erased-words-cleaned";
/** Several deletions share a clean-up, but they can't put it off for ever. */
const CLEAN_UP_AFTER_MILLIS = 10 * 60_000;
const CLEAN_UP_WITHIN_MILLIS = 30 * 60_000;
/** A locked file or a busy disk passes, so one failure is no reason to worry anybody. */
const ATTEMPTS = 3;
/** Halves a batch that took too long, and doubles one that was full and didn't. */
export const nextBatchSize = (size: number, rows: number, millis: number, most = BATCH_SIZE) =>
  millis > BATCH_MILLIS
    ? Math.max(1, Math.floor(size / 2))
    : rows < size
      ? size
      : Math.min(most, size * 2);

const LOG_WAIT_MILLIS = 100;
const LOG_TRIES = 5;
const ERASED_TITLE = "Deleted thread";

/** What an erased thread keeps, so that late messages find "deleted" and its folder is cleaned. */
const KEPT_OF_A_THREAD = [
  "createdBy",
  "creationSource",
  "id",
  "projectId",
  "providerInstanceId",
  "modelSelection",
  "runtimeMode",
  "interactionMode",
  "branch",
  "worktreePath",
  "historyOrigin",
  "startedOutside",
  "contextRewind",
  "contextSplit",
  "forkedFrom",
  "createdAt",
  "updatedAt",
  "archivedAt",
  "homeProfileId",
  "deletedAt",
  "eraseRequestedAt",
] as const;

/** Rows of one run, for a thread whose earlier runs a live fork still shows. */
const ROWS_OF_A_RUN: Readonly<Record<string, string>> = {
  orchestration_v2_projection_messages: "run_id",
  orchestration_v2_projection_turn_items: "run_id",
  orchestration_v2_projection_plans: "run_id",
  orchestration_v2_projection_subagents: "run_id",
  orchestration_v2_projection_context_handoffs: "target_run_id",
};

const decodeStored = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);
const encodeStored = Schema.encodeSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);
const decodeCleanup = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ attachmentIds: Schema.Array(Schema.String) })),
);
const checkThread = Schema.decodeUnknownEffect(OrchestrationV2AppThreadJson);

export interface EraserReport {
  readonly erased: ReadonlyArray<ThreadId>;
  /** A live fork still shows a part, or has yet to take it over. Each look comes back to them. */
  readonly shownByForks: ReadonlyArray<ThreadId>;
  /** Work for the thread is still under way, or an attempt failed. The next look comes soon. */
  readonly busy: ReadonlyArray<ThreadId>;
  readonly failed: ReadonlyArray<ThreadId>;
}

/**
 * Erases the words of threads that a person deleted for good. A marked thread that is not erased yet
 * is the list of what is left to do, so a stop at any point loses nothing. Every statement asks for
 * the mark again, so a thread without one keeps everything.
 */
export class ThreadEraser extends Context.Service<
  ThreadEraser,
  {
    /** Works through the list once. A thread that failed is left alone until `tryAgain`. */
    readonly look: Effect.Effect<EraserReport>;
    readonly tryAgain: Effect.Effect<EraserReport>;
    /** How many threads could not be erased, as of the last look. */
    readonly failures: Stream.Stream<number>;
    /**
     * Removes the erased words from the database's log and, at most once a day, from the search
     * index. `anyone` does so for the words of Weavewing's own helpers alone, too. False if it is
     * worth another try soon. A large database keeps owing the index, which is none.
     */
    readonly forget: (owedBy: "person" | "anyone") => Effect.Effect<boolean>;
  }
>()("weave/orchestration-v2/ThreadEraser") {}

export const make = Effect.fn("ThreadEraser.make")(function* (
  rest: Effect.Effect<void>,
  searchRewriteMaxBytes = SEARCH_REWRITE_MAX_BYTES,
) {
  const sql = yield* SqlClient.SqlClient;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const shownByLiveForks = lastRunsShown(sql, "unerased");
  const isAwaited = isAwaitedByCopy(sql);
  /** How often erasing a thread has failed. After the last attempt it is left alone. */
  const failed = new Map<ThreadId, number>();
  const failures = yield* SubscriptionRef.make(0);

  const marked = (threadId: ThreadId) => sql`EXISTS (
    SELECT 1 FROM orchestration_v2_projection_threads AS permitted
    WHERE permitted.thread_id = ${threadId}
      AND permitted.deleted_at IS NOT NULL
      AND json_extract(permitted.payload_json, '$.eraseRequestedAt') IS NOT NULL
  )`;

  // Overwrites what it frees. Only here, because it makes every deletion slower.
  const overwriting = <A, E, R>(work: Effect.Effect<A, E, R>) =>
    sql.withTransaction(
      sql`PRAGMA secure_delete = ON`.pipe(
        Effect.andThen(work),
        Effect.ensuring(Effect.ignore(sql`PRAGMA secure_delete = OFF`)),
      ),
    );

  // Only an answer is kept. A failed check is asked again, or nothing would be erased until the
  // next start.
  let indexed: boolean | undefined;
  const hasIndex = Effect.gen(function* () {
    indexed ??=
      (yield* sql`SELECT 1 FROM sqlite_master WHERE name = 'orchestration_v2_message_search'`)
        .length > 0;
    return indexed;
  });
  const tellSearch = (command: string, rank: number | null) =>
    sql`INSERT INTO orchestration_v2_message_search (orchestration_v2_message_search, rank)
      VALUES (${command}, CAST(${rank} AS INTEGER))`;
  // With each commit the search index merges its parts, more the more messages went. That held up
  // everybody for hundreds of milliseconds. `forget` merges anyway, so it doesn't here. The
  // setting is back before the commit, so nobody else ever sees it.
  const overwritingMessages = <A, E, R>(work: Effect.Effect<A, E, R>) =>
    overwriting(
      Effect.gen(function* () {
        if (!(yield* hasIndex)) return yield* work;
        const [usual] = yield* sql<{ readonly v: number }>`
          SELECT v FROM orchestration_v2_message_search_config WHERE k = 'automerge'`;
        yield* tellSearch("automerge", 0);
        const done = yield* work;
        yield* tellSearch("flush", null);
        yield* tellSearch("automerge", usual?.v ?? SEARCH_AUTOMERGE);
        return done;
      }),
    );

  const { keepTurns, keepRuns } = KeptSpend.make(sql, {
    marked,
    overwriting,
    overwritingMessages,
    rest,
  });

  let batchSize = BATCH_SIZE / 4;
  const deleteRows = Effect.fn("ThreadEraser.deleteRows")(function* (
    threadId: ThreadId,
    table: string,
    where: Statement.Fragment,
  ) {
    let deleted = 0;
    for (;;) {
      const size = batchSize;
      const started = yield* Clock.currentTimeMillis;
      const within =
        table === "orchestration_v2_projection_messages" ? overwritingMessages : overwriting;
      const rows = yield* within(sql`
        DELETE FROM ${sql(table)}
        WHERE rowid IN (SELECT rowid FROM ${sql(table)} WHERE ${where} LIMIT ${size})
          AND ${marked(threadId)}
        RETURNING 1 AS gone
      `);
      const millis = (yield* Clock.currentTimeMillis) - started;
      batchSize = nextBatchSize(size, rows.length, millis);
      deleted += rows.length;
      if (rows.length > 0) yield* rest;
      if (rows.length < size) return deleted;
    }
  });

  const isBusy = (threadId: ThreadId) =>
    sql<{ readonly busy: number }>`
      WITH RECURSIVE family(thread_id) AS (
        SELECT ${threadId}
        UNION
        SELECT transfer.target_thread_id
        FROM family
        JOIN orchestration_v2_projection_context_transfers AS transfer
          ON transfer.source_thread_id = family.thread_id AND transfer.type = 'fork'
      )
      SELECT EXISTS (
        -- A deleted fork's clean-up reads which files of its source nobody shows any more.
        SELECT 1 FROM family
        JOIN orchestration_v2_projection_threads AS thread USING (thread_id)
        JOIN orchestration_v2_effect_outbox AS effect USING (thread_id)
        WHERE thread.deleted_at IS NOT NULL AND effect.status IN ('pending', 'running')
      ) AS busy
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.map((rows) => rows[0]?.busy === 1),
    );

  const keptEvents = (threadId: ThreadId) =>
    sql<{ readonly sequence: number; readonly event_type: string; readonly is_spend: number }>`
      SELECT sequence, event_type, ${KeptSpend.isKeptSpend(sql)} AS is_spend
      FROM orchestration_events
      WHERE aggregate_kind = 'thread' AND stream_id = ${threadId}
        AND (
          (application_event_version = 2 AND event_type IN ('thread.created', 'thread.deleted'))
          OR sequence = (
            SELECT MAX(newest.sequence) FROM orchestration_events AS newest
            WHERE newest.aggregate_kind = 'thread' AND newest.stream_id = ${threadId}
          )
        )
    `;

  // Forks show rows, never events, so the events go even while a fork still shows a part.
  const deleteEvents = Effect.fn("ThreadEraser.deleteEvents")(function* (threadId: ThreadId) {
    const kept = (yield* keptEvents(threadId)).map(({ sequence }) => sequence);
    if (kept.length === 0) return;
    yield* deleteRows(
      threadId,
      "orchestration_events",
      sql`aggregate_kind = 'thread' AND stream_id = ${threadId} AND sequence NOT IN ${sql.in(kept)}
        -- What a turn without totals has used is known from these alone.
        AND NOT (event_type = 'provider-turn.updated' AND EXISTS (
          SELECT 1 FROM orchestration_v2_projection_provider_turns AS turn
          WHERE turn.provider_turn_id = json_extract(orchestration_events.payload_json, '$.id')
            AND json_extract(turn.payload_json, '$.turnTokenUsage') IS NULL
        ))`,
    );
  });

  const laterRuns = (threadId: ThreadId, lastShown: number) => sql`(
    SELECT run_id FROM orchestration_v2_projection_runs
    WHERE thread_id = ${threadId} AND ordinal > ${lastShown}
  )`;

  const deleteLaterRuns = Effect.fn("ThreadEraser.deleteLaterRuns")(function* (
    threadId: ThreadId,
    lastShown: number,
  ) {
    const later = laterRuns(threadId, lastShown);
    for (const [table, column] of Object.entries(ROWS_OF_A_RUN))
      yield* deleteRows(
        threadId,
        table,
        sql`thread_id = ${threadId} AND ${sql(column)} IN ${later}
          AND NOT ${KeptSpend.isKeptSpend(sql)}`,
      );
    yield* deleteRows(
      threadId,
      "orchestration_v2_projection_runtime_requests",
      sql`thread_id = ${threadId} AND node_id IN (
        SELECT node_id FROM orchestration_v2_projection_nodes
        WHERE thread_id = ${threadId} AND run_id IN ${later}
      )`,
    );
  });

  const rowsOf = (table: string, columns: ReadonlyArray<string>, threadId: ThreadId) => {
    switch (table) {
      case "scheduled_task_event_subjects":
        // The automation says what its subjects are. A thread's id may read like a channel's.
        return sql`subject = ${threadId} AND (owned = 1 OR NOT EXISTS (
          SELECT 1 FROM scheduled_tasks AS task
          WHERE task.task_id = ${sql(table)}.task_id
            AND json_extract(task.schedule_json, '$.event') = 'channel_post'
            AND subject IN ('channel:' || json_extract(task.schedule_json, '$.channelId'),
              'held:channel:' || json_extract(task.schedule_json, '$.channelId'))
        ))`;
      case "orchestration_v2_projection_provider_sessions":
        return sql`thread_id = ${threadId} AND NOT EXISTS (
          SELECT 1 FROM orchestration_v2_projection_provider_session_bindings AS other
          WHERE other.provider_session_id = ${sql(table)}.provider_session_id
            AND other.thread_id <> ${threadId}
        )`;
      default:
        return sql.or(columns.map((column) => sql`${sql(column)} = ${threadId}`));
    }
  };

  const emptyThread = Effect.fn("ThreadEraser.emptyThread")(function* (threadId: ThreadId) {
    const [row] = yield* sql<{ readonly payload_json: string }>`
      SELECT payload_json FROM orchestration_v2_projection_threads
      WHERE thread_id = ${threadId} AND ${marked(threadId)}`;
    if (row === undefined) return;
    const stored = decodeStored(row.payload_json);
    const { sideChatAnchor: _words, ...lineage } = stored.lineage as Record<string, unknown>;
    const emptied: Record<string, unknown> = {
      ...Object.fromEntries(
        KEPT_OF_A_THREAD.flatMap((key) => (key in stored ? [[key, stored[key]]] : [])),
      ),
      title: ERASED_TITLE,
      activeProviderThreadId: null,
      lineage,
      erasedAt: DateTime.formatIso(yield* DateTime.now),
    };
    yield* checkThread(emptied);
    const { eraseRequestedAt: _asked, erasedAt: _erased, ...before } = emptied;
    const created = encodeStored({ ...before, archivedAt: null, deletedAt: null });
    const deleted = encodeStored(emptied);
    for (const { sequence, event_type, is_spend } of yield* keptEvents(threadId)) {
      if (is_spend === 1) continue;
      const type = event_type === "thread.created" ? event_type : "thread.deleted";
      yield* sql`UPDATE orchestration_events
        SET event_type = ${type},
          payload_json = ${type === "thread.created" ? created : deleted},
          metadata_json = '{}', application_event_version = 2
        WHERE sequence = ${sequence}`;
    }
    yield* sql`UPDATE orchestration_v2_projection_context_transfers
      SET payload_json = json_set(payload_json, '$.error', NULL)
      WHERE target_thread_id = ${threadId}`;
    yield* sql`DELETE FROM orchestration_v2_effect_outbox
      WHERE thread_id = ${threadId} AND status <> 'failed'`;
    yield* sql`UPDATE orchestration_v2_effect_outbox
      SET payload_json = '{}', last_error = NULL WHERE thread_id = ${threadId}`;
    yield* sql`UPDATE orchestration_v2_thread_launch_workflows
      SET title = ${ERASED_TITLE}, last_error = NULL WHERE thread_id = ${threadId}`;
    yield* sql`UPDATE storage_cleanup_removals
      SET thread_title = ${ERASED_TITLE} WHERE thread_id = ${threadId}`;
    yield* sql`UPDATE orchestration_v2_projection_threads
      SET title = ${ERASED_TITLE}, active_provider_thread_id = NULL, payload_json = ${deleted}
      WHERE thread_id = ${threadId}`;
  }, overwriting);

  const removeFiles = Effect.fn("ThreadEraser.removeFiles")(function* (threadId: ThreadId) {
    for (const file of [
      path.join(config.stateDir, "thread-workspaces", threadWorkspaceFile(threadId)),
      annotationPath(config.stateDir, threadId, path),
    ])
      yield* fs.remove(file, { force: true });
    const logs = path.dirname(config.providerEventLogPath);
    for (const name of yield* fs.readDirectory(logs).pipe(
      Effect.catchIf(
        ({ reason }) => reason._tag === "NotFound",
        () => Effect.succeed([]),
      ),
    ))
      if (isProviderLogOfThread(config.providerEventLogPath, name, threadId))
        yield* fs.remove(path.join(logs, name), { force: true });
  });

  // The deletion's own clean-up gives up after a few attempts, and its files would stay for good.
  const finishAttachments = Effect.fn("ThreadEraser.finishAttachments")(function* (
    threadId: ThreadId,
  ) {
    const left = yield* sql<{ readonly effect_id: string; readonly payload_json: string }>`
      SELECT effect_id, payload_json FROM orchestration_v2_effect_outbox
      WHERE thread_id = ${threadId} AND effect_type = 'attachment.cleanup' AND status = 'failed'`;
    for (const { effect_id, payload_json } of left) {
      const { attachmentIds } = yield* decodeCleanup(payload_json);
      yield* removeAttachmentFiles(
        fs,
        config.attachmentsDir,
        yield* projections.getRemovableAttachmentIds(threadId, attachmentIds),
      );
      yield* sql`UPDATE orchestration_v2_effect_outbox
        SET status = 'succeeded', last_error = NULL WHERE effect_id = ${effect_id}`;
    }
  });

  // Weavewing's own helpers come and go all day, too often to rewrite the index for each. Their
  // words wait for a person's next deletion or the next start.
  const oweCleaning = Effect.fn("ThreadEraser.oweCleaning")(function* (
    threadId: ThreadId,
    lastShown: number | null,
  ) {
    const now = DateTime.formatIso(yield* DateTime.now);
    // A thread that a fork still shows comes up at every look, mostly with nothing left to delete.
    const messages = yield* sql`SELECT 1 FROM orchestration_v2_projection_messages
      WHERE thread_id = ${threadId} AND NOT ${KeptSpend.isKeptSpend(sql)}
        AND ${lastShown === null ? sql`1` : sql`run_id IN ${laterRuns(threadId, lastShown)}`}
      LIMIT 1`;
    for (const owed of messages.length > 0 ? [SEARCH_OWED, LOG_OWED] : [LOG_OWED])
      yield* sql`INSERT INTO orchestration_v2_projection_metadata
          (projection_name, schema_version, last_sequence, updated_at)
        SELECT ${owed}, 1,
          json_extract(payload_json, '$.lineage.commentAnswerer') IS NULL
            AND json_extract(payload_json, '$.lineage.goalLook') IS NULL,
          ${now}
        FROM orchestration_v2_projection_threads
        WHERE thread_id = ${threadId}
        ON CONFLICT (projection_name) DO UPDATE SET
          last_sequence = MAX(last_sequence, excluded.last_sequence),
          updated_at = excluded.updated_at`;
  });

  const hasNote = (name: string, where: Statement.Fragment) =>
    sql`SELECT 1 FROM orchestration_v2_projection_metadata
      WHERE projection_name = ${name} AND ${where}`.pipe(Effect.map((rows) => rows.length > 0));
  const note = Effect.fn("ThreadEraser.note")(function* (name: string) {
    const now = DateTime.formatIso(yield* DateTime.now);
    yield* sql`INSERT INTO orchestration_v2_projection_metadata
        (projection_name, schema_version, last_sequence, updated_at)
      VALUES (${name}, 1, 0, ${now})
      ON CONFLICT (projection_name) DO UPDATE SET updated_at = excluded.updated_at`;
  });
  const settle = (name: string) =>
    sql`DELETE FROM orchestration_v2_projection_metadata WHERE projection_name = ${name}`;

  const erase = Effect.fn("ThreadEraser.erase")(function* (threadId: ThreadId) {
    if (yield* isBusy(threadId)) return "busy" as const;
    if (yield* isAwaited(threadId)) return "shownByForks" as const;
    yield* finishAttachments(threadId);
    const { with_fork: lastShown } = yield* shownByLiveForks(threadId, threadId);
    if (lastShown === null) yield* keepTurns(threadId);
    yield* oweCleaning(threadId, lastShown);
    yield* keepRuns(threadId, lastShown ?? -1);
    yield* deleteEvents(threadId);
    if (lastShown !== null) {
      yield* deleteLaterRuns(threadId, lastShown);
      return "shownByForks" as const;
    }
    for (const [table, fate] of Object.entries(THREAD_ERASURE)) {
      if (!("erased" in fate)) continue;
      const rows = rowsOf(table, [fate.erased].flat(), threadId);
      yield* deleteRows(
        threadId,
        table,
        "but" in fate ? sql`${rows} AND NOT ${KeptSpend.isKeptSpend(sql)}` : rows,
      );
    }
    yield* removeFiles(threadId);
    yield* emptyThread(threadId);
    return "erased" as const;
  });

  const oneAtATime = yield* Semaphore.make(1);

  const look = Effect.gen(function* () {
    const list = yield* sql<{ readonly thread_id: ThreadId }>`
      SELECT thread_id FROM orchestration_v2_projection_threads
      WHERE deleted_at IS NOT NULL
        AND json_extract(payload_json, '$.eraseRequestedAt') IS NOT NULL
        AND json_extract(payload_json, '$.erasedAt') IS NULL
      ORDER BY deleted_at, thread_id
    `.pipe(NodeSqliteClient.readOnly);
    const report = {
      erased: new Array<ThreadId>(),
      shownByForks: new Array<ThreadId>(),
      busy: new Array<ThreadId>(),
      failed: new Array<ThreadId>(),
    };
    for (const { thread_id: threadId } of list) {
      const before = failed.get(threadId) ?? 0;
      const outcome =
        before >= ATTEMPTS
          ? ("failed" as const)
          : yield* erase(threadId).pipe(
              Effect.tap(() => Effect.sync(() => failed.delete(threadId))),
              Effect.catchCause((cause) =>
                Effect.logWarning("could not erase a deleted thread", {
                  threadId,
                  attempt: before + 1,
                  cause,
                }).pipe(
                  Effect.andThen(Effect.sync(() => failed.set(threadId, before + 1))),
                  Effect.as(before + 1 < ATTEMPTS ? ("busy" as const) : ("failed" as const)),
                ),
              ),
            );
      report[outcome].push(threadId);
      yield* rest;
    }
    yield* SubscriptionRef.set(failures, report.failed.length);
    return report satisfies EraserReport;
  }).pipe(
    Effect.catch((cause) =>
      Effect.logWarning("could not list the deleted threads to erase", { cause }).pipe(
        Effect.as({ erased: [], shownByForks: [], busy: [], failed: [] } satisfies EraserReport),
      ),
    ),
    oneAtATime.withPermit,
    Effect.withSpan("ThreadEraser.look"),
  );

  // Until this worked, the log beside the database still holds what was erased. Every write waits
  // along, so each try is short. Mostly it is the log's own background copy that is in the way.
  const tryToEmptyLog = Effect.gen(function* () {
    const connection = yield* sql.reserve;
    const run = (statement: string) => connection.execute(statement, [], undefined);
    yield* run(`PRAGMA busy_timeout = ${LOG_WAIT_MILLIS}`);
    const [outcome] = yield* run("PRAGMA wal_checkpoint(TRUNCATE)").pipe(
      Effect.ensuring(Effect.ignore(run("PRAGMA busy_timeout = 5000"))),
    );
    return (outcome as { readonly busy: number } | undefined)?.busy === 0;
  }).pipe(Effect.scoped);
  const emptyLog = Effect.gen(function* () {
    for (let tries = 1; !(yield* tryToEmptyLog); tries += 1) {
      if (tries === LOG_TRIES) return false;
      yield* rest;
    }
    return true;
  });

  // The index only marks a deleted message, and its words stay in the file until it is merged.
  const mergeSearch = Effect.gen(function* () {
    if (!(yield* hasIndex)) return;
    const changes = sql<{ readonly count: number }>`SELECT total_changes() AS count`.pipe(
      Effect.map((rows) => rows[0]?.count ?? 0),
    );
    // A negative number starts a merge of everything, and the positive ones carry it on.
    for (let size = SEARCH_MERGE_PAGES / 4, pages = -size; ; pages = size) {
      const started = yield* Clock.currentTimeMillis;
      const changed = yield* overwriting(
        Effect.gen(function* () {
          const before = yield* changes;
          yield* tellSearch("merge", pages);
          return (yield* changes) - before;
        }),
      );
      if (changed < 2) break;
      const millis = (yield* Clock.currentTimeMillis) - started;
      size = nextBatchSize(size, size, millis, SEARCH_MERGE_PAGES);
      yield* rest;
    }
  });

  const forget = Effect.fn("ThreadEraser.forget")(
    function* (owedBy: "person" | "anyone") {
      const clearLog = Effect.gen(function* () {
        if (!(yield* hasNote(LOG_OWED, sql`1`))) return true;
        if (!(yield* emptyLog)) return false;
        yield* settle(LOG_OWED);
        return true;
      });
      if (!(yield* clearLog)) return false;
      if (!(yield* hasNote(SEARCH_OWED, sql`last_sequence >= ${owedBy === "person" ? 1 : 0}`)))
        return true;
      const [database] = yield* sql<{ readonly bytes: number }>`
        SELECT page_count * page_size AS bytes FROM pragma_page_count, pragma_page_size`;
      if (database === undefined || database.bytes > searchRewriteMaxBytes) return true;
      const yesterday = DateTime.formatIso(DateTime.subtract(yield* DateTime.now, { days: 1 }));
      if (yield* hasNote(SEARCH_CLEANED, sql`updated_at > ${yesterday}`)) return false;
      yield* note(LOG_OWED);
      yield* mergeSearch;
      yield* note(SEARCH_CLEANED);
      yield* settle(SEARCH_OWED);
      return yield* clearLog;
    },
    Effect.catch((cause) =>
      Effect.logWarning("could not clean up after erasing", { cause }).pipe(Effect.as(false)),
    ),
    oneAtATime.withPermit,
  );

  return ThreadEraser.of({
    look,
    // One attempt each, because somebody waits for the answer.
    tryAgain: Effect.sync(() => {
      for (const threadId of failed.keys()) failed.set(threadId, ATTEMPTS - 1);
    }).pipe(Effect.andThen(look)),
    failures: SubscriptionRef.changes(failures).pipe(Stream.changes),
    forget,
  });
});

/**
 * Nothing happens until an app is connected and has had time to load. After that the worker looks
 * once, and again after each deletion.
 */
export const start = Effect.fn("ThreadEraser.start")(function* (eraser: ThreadEraser["Service"]) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const policy = yield* BackgroundPolicy.BackgroundPolicy;
  const wakes = yield* Queue.sliding<void>(1);
  const lookUntilDone = Effect.gen(function* () {
    for (;;) {
      // The deletion's own jobs, such as stopping an agent, go first.
      yield* Effect.sleep("5 seconds");
      if ((yield* eraser.look).busy.length === 0) return;
      yield* Queue.take(wakes).pipe(Effect.timeoutOption("1 minute"));
    }
  });
  yield* forkParked(
    Stream.runForEach(orchestrator.streamDomainEvents, (event) =>
      event.type === "thread.deleted" ||
      // A copy has taken what it needs, and its source may be waiting for that.
      (event.type === "context-transfer.updated" &&
        event.payload.type === "fork" &&
        event.payload.status !== "pending") ||
      (event.type === "context-handoff.updated" &&
        event.payload.delivery !== undefined &&
        event.payload.delivery.status !== "pending")
        ? Queue.offer(wakes, undefined)
        : Effect.void,
    ).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("the eraser no longer hears about deletions", { cause }),
      ),
    ),
  );
  yield* forkParked(
    Effect.gen(function* () {
      while ((yield* policy.snapshot).leases.length === 0) yield* Effect.sleep("10 seconds");
      yield* Effect.sleep("30 seconds");
      for (let owedBy: "person" | "anyone" = "anyone"; ; owedBy = "person") {
        yield* lookUntilDone;
        // Several deletions in a row share one clean-up.
        do {
          const latest = (yield* Clock.currentTimeMillis) + CLEAN_UP_WITHIN_MILLIS;
          const quiet = Effect.map(Clock.currentTimeMillis, (now) =>
            Math.min(CLEAN_UP_AFTER_MILLIS, Math.max(0, latest - now)),
          );
          while (Option.isSome(yield* Queue.take(wakes).pipe(Effect.timeoutOption(yield* quiet))))
            yield* lookUntilDone;
        } while (!(yield* eraser.forget(owedBy)));
        yield* Queue.take(wakes);
      }
    }),
  );
});

export const layer = Layer.effect(
  ThreadEraser,
  Effect.gen(function* () {
    const eraser = yield* make(Effect.sleep("50 millis"));
    yield* start(eraser);
    return eraser;
  }),
);
