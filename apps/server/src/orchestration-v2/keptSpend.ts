// @effect-diagnostics nodeBuiltinImport:off
import * as NodeCrypto from "node:crypto";

import type { ThreadId } from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";
import type * as Statement from "effect/sql/Statement";

import { firstMessage } from "../scheduledTasks/AutomationLimits.ts";

const BATCH_SIZE = 50;
const Stored = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown));
const decode = Schema.decodeUnknownEffect(Stored);
const encode = Schema.encodeEffect(Stored);
type Stored = typeof Stored.Type;

const pick = (stored: Stored, keys: ReadonlyArray<string>): Stored =>
  Object.fromEntries(keys.flatMap((key) => (key in stored ? [[key, stored[key]]] : [])));

/** Marks a row that holds only what was used, so that erasing leaves it. */
const KEPT = { erased: true };
export const isKeptSpend = (sql: SqlClient.SqlClient) =>
  sql.literal("json_extract(payload_json, '$.erased') IS 1");

/** In place of an id that leads to the conversation in the provider's own files. */
const unnamed = (what: "session" | "turn" | "task" | "event") =>
  `erased-${what}:${NodeCrypto.randomUUID()}`;

const TURN = [
  "runAttemptId",
  "ordinal",
  "status",
  "startedAt",
  "completedAt",
  "turnTokenUsage",
  "model",
];
/** One request's report. Limits add them up for a turn that never got its totals. */
const REPORT = [
  "usedTokens",
  "inputTokens",
  "cachedInputTokens",
  "outputTokens",
  "promptCacheExpiresAt",
  "updatedAt",
];
const RUN = [
  "id",
  "threadId",
  "ordinal",
  "providerInstanceId",
  "modelSelection",
  "userMessageId",
  "status",
  "requestedAt",
  "startedAt",
  "completedAt",
  "restartContinuationOfRunId",
  "contextRewindOfRunId",
];
const ATTEMPT = [
  "id",
  "runId",
  "attemptOrdinal",
  "providerInstanceId",
  "reason",
  "status",
  "startedAt",
  "completedAt",
];
const MESSAGE = [
  "createdBy",
  "creationSource",
  "scheduledTaskId",
  "senderThreadId",
  "id",
  "threadId",
  "runId",
  "createdAt",
  "updatedAt",
];
const TASK = [
  "threadId",
  "runId",
  "origin",
  "createdBy",
  "driver",
  "providerInstanceId",
  "childThreadId",
  "model",
  "status",
  "startedAt",
  "completedAt",
  "updatedAt",
];

/**
 * What a thread has used stays when its words are erased: spending and the limits of automations
 * count it. The rows stay where their readers look, without words or the provider's own ids.
 */
export const make = (
  sql: SqlClient.SqlClient,
  options: {
    readonly marked: (threadId: ThreadId) => Statement.Fragment;
    readonly overwriting: <A, E, R>(
      work: Effect.Effect<A, E, R>,
    ) => Effect.Effect<A, E | SqlError, R>;
    readonly rest: Effect.Effect<void>;
  },
) => {
  const { marked, overwriting, rest } = options;

  /** Empties one batch after another until none is left, each only while the mark is there. */
  const inBatches = Effect.fn("KeptSpend.inBatches")(function* <Row, E, R, E2, R2>(
    threadId: ThreadId,
    read: Effect.Effect<ReadonlyArray<Row>, E, R>,
    empty: (row: Row) => Effect.Effect<unknown, E2, R2>,
  ) {
    for (;;) {
      const count = yield* overwriting(
        Effect.gen(function* () {
          const permitted = yield* sql`SELECT 1 WHERE ${marked(threadId)}`;
          const rows = permitted.length === 0 ? [] : yield* read;
          yield* Effect.forEach(rows, empty, { discard: true });
          return rows.length;
        }),
      );
      if (count > 0) yield* rest;
      if (count < BATCH_SIZE) return;
    }
  });

  const unnameSession = Effect.fn("KeptSpend.unnameSession")(function* (
    threadId: ThreadId,
    session: string,
  ) {
    const id = unnamed("session");
    const [row] = yield* sql<{
      readonly provider: string;
      readonly driver: string | null;
      readonly provider_instance_id: string | null;
      readonly updated_at: string;
      readonly payload_json: string;
    }>`SELECT provider, driver, provider_instance_id, updated_at, payload_json
      FROM orchestration_v2_projection_provider_threads WHERE provider_thread_id = ${session}`;
    if (row !== undefined) {
      const { payload_json, ...columns } = row;
      const stored = yield* decode(payload_json);
      const payload = {
        ...pick(stored, ["driver", "providerInstanceId", "createdAt", "updatedAt"]),
        ...KEPT,
        id,
        providerSessionId: null,
        appThreadId: threadId,
        ownerNodeId: null,
        nativeThreadRef: null,
        nativeConversationHeadRef: null,
        status: "closed",
        firstRunOrdinal: null,
        lastRunOrdinal: null,
        handoffIds: [],
        forkedFrom: null,
      };
      yield* sql`INSERT INTO orchestration_v2_projection_provider_threads ${sql.insert({
        ...columns,
        provider_thread_id: id,
        thread_id: threadId,
        status: "closed",
        payload_json: yield* encode(payload),
      })}`;
    }
    yield* sql`UPDATE orchestration_v2_projection_provider_turns SET provider_thread_id = ${id}
      WHERE thread_id = ${threadId} AND provider_thread_id = ${session}`;
  });

  const emptyTurn = Effect.fn("KeptSpend.emptyTurn")(function* (
    threadId: ThreadId,
    row: {
      readonly provider_turn_id: string;
      readonly provider_thread_id: string;
      readonly payload_json: string;
    },
  ) {
    const id = unnamed("turn");
    const emptied = (stored: Stored, more: Stored) =>
      encode({
        ...pick(stored, TURN),
        ...KEPT,
        id,
        providerThreadId: row.provider_thread_id,
        nodeId: "erased",
        nativeTurnRef: null,
        ...more,
      });
    const stored = yield* decode(row.payload_json);
    yield* sql`UPDATE orchestration_v2_projection_provider_turns
      SET provider_turn_id = ${id}, node_id = 'erased', payload_json = ${yield* emptied(stored, {})}
      WHERE provider_turn_id = ${row.provider_turn_id}`;
    if (stored.turnTokenUsage !== undefined) return;
    const reports = yield* sql<{ readonly sequence: number; readonly payload_json: string }>`
      SELECT sequence, payload_json FROM orchestration_events
      WHERE aggregate_kind = 'thread' AND stream_id = ${threadId}
        AND event_type = 'provider-turn.updated'
        AND json_extract(payload_json, '$.id') = ${row.provider_turn_id}`;
    for (const { sequence, payload_json } of reports) {
      const report = yield* decode(payload_json);
      const { tokenUsage, nativeTurnRef } = report as {
        readonly tokenUsage?: Stored;
        readonly nativeTurnRef?: { readonly driver: string } | null;
      };
      const payload = yield* emptied(report, {
        ...(tokenUsage === undefined ? {} : { tokenUsage: pick(tokenUsage, REPORT) }),
        nativeTurnRef: nativeTurnRef
          ? { driver: nativeTurnRef.driver, nativeId: null, strength: "none" }
          : null,
      });
      yield* sql`UPDATE orchestration_events
        SET event_id = ${unnamed("event")}, payload_json = ${payload}, metadata_json = '{}'
        WHERE sequence = ${sequence}`;
    }
  });

  /** The tokens, model and time of each turn, for any thread. */
  const keepTurns = Effect.fn("KeptSpend.keepTurns")(function* (threadId: ThreadId) {
    yield* inBatches(
      threadId,
      sql<{ readonly id: string }>`
        SELECT DISTINCT provider_thread_id AS id FROM orchestration_v2_projection_provider_turns
        WHERE thread_id = ${threadId} AND provider_thread_id NOT LIKE 'erased-session:%'
        LIMIT ${BATCH_SIZE}`,
      ({ id }) => unnameSession(threadId, id),
    );
    yield* inBatches(
      threadId,
      sql<{
        readonly provider_turn_id: string;
        readonly provider_thread_id: string;
        readonly payload_json: string;
      }>`
        SELECT provider_turn_id, provider_thread_id, payload_json
        FROM orchestration_v2_projection_provider_turns
        WHERE thread_id = ${threadId} AND NOT ${isKeptSpend(sql)}
        LIMIT ${BATCH_SIZE}`,
      (row) => emptyTurn(threadId, row),
    );
  });

  const emptyMessage = Effect.fn("KeptSpend.emptyMessage")(function* (
    messageId: string,
    role: "user" | "system",
  ) {
    const [row] = yield* sql<{ readonly payload_json: string }>`
      SELECT payload_json FROM orchestration_v2_projection_messages
      WHERE message_id = ${messageId}`;
    if (row === undefined) return;
    const payload = yield* encode({
      ...pick(yield* decode(row.payload_json), MESSAGE),
      ...KEPT,
      nodeId: null,
      role,
      text: "",
      attachments: [],
      streaming: false,
    });
    yield* sql`UPDATE orchestration_v2_projection_messages
      SET role = ${role}, node_id = NULL, search_text = NULL, payload_json = ${payload}
      WHERE message_id = ${messageId}`;
    yield* sql`DELETE FROM link_mentions WHERE message_id = ${messageId}`;
  });

  /**
   * For a thread that an automation ran in also who started each run after `afterRun` and which
   * helpers it started, because its limits go by that.
   */
  const keepRuns = Effect.fn("KeptSpend.keepRuns")(function* (
    threadId: ThreadId,
    afterRun: number,
  ) {
    const automated = yield* sql`SELECT 1
      WHERE ${threadId} LIKE 'automation-thread:%'
        OR EXISTS (SELECT 1 FROM scheduled_tasks WHERE thread_id = ${threadId})
        OR EXISTS (SELECT 1 FROM scheduled_task_runs WHERE thread_id = ${threadId})`;
    if (automated.length === 0) return;
    const later = sql`run_id IN (SELECT run_id FROM orchestration_v2_projection_runs
      WHERE thread_id = ${threadId} AND ordinal > ${afterRun})`;
    yield* inBatches(
      threadId,
      sql<{
        readonly run_id: string;
        readonly payload_json: string;
        readonly started_by: string | null;
      }>`
        SELECT r.run_id, r.payload_json, m.message_id AS started_by
        FROM orchestration_v2_projection_runs r
        LEFT JOIN orchestration_v2_projection_messages m ON ${firstMessage(sql)}
        WHERE r.thread_id = ${threadId} AND r.ordinal > ${afterRun}
          AND json_extract(r.payload_json, '$.erased') IS NOT 1
        LIMIT ${BATCH_SIZE}`,
      Effect.fnUntraced(function* (row) {
        const stored = yield* decode(row.payload_json);
        // A message that restarted the run isn't the one that began it. What told them apart goes.
        if (typeof stored.userMessageId === "string" && stored.userMessageId !== row.started_by)
          yield* emptyMessage(stored.userMessageId, "system");
        if (row.started_by !== null) yield* emptyMessage(row.started_by, "user");
        const payload = yield* encode({
          ...pick(stored, RUN),
          ...KEPT,
          providerThreadId: null,
          rootNodeId: null,
          activeAttemptId: null,
          checkpointId: null,
          contextHandoffId: null,
        });
        yield* sql`UPDATE orchestration_v2_projection_runs
          SET provider_thread_id = NULL, payload_json = ${payload} WHERE run_id = ${row.run_id}`;
      }),
    );
    yield* inBatches(
      threadId,
      sql<{ readonly attempt_id: string; readonly payload_json: string }>`
        SELECT attempt_id, payload_json FROM orchestration_v2_projection_run_attempts
        WHERE thread_id = ${threadId} AND ${later} AND NOT ${isKeptSpend(sql)}
        LIMIT ${BATCH_SIZE}`,
      Effect.fnUntraced(function* ({ attempt_id, payload_json }) {
        const payload = yield* encode({
          ...pick(yield* decode(payload_json), ATTEMPT),
          ...KEPT,
          rootNodeId: "erased",
          providerThreadId: "erased",
          providerTurnId: null,
        });
        yield* sql`UPDATE orchestration_v2_projection_run_attempts
          SET root_node_id = 'erased', provider_thread_id = 'erased', provider_turn_id = NULL,
            payload_json = ${payload}
          WHERE attempt_id = ${attempt_id}`;
      }),
    );
    yield* inBatches(
      threadId,
      sql<{ readonly subagent_id: string; readonly payload_json: string }>`
        SELECT subagent_id, payload_json FROM orchestration_v2_projection_subagents
        WHERE thread_id = ${threadId} AND ${later} AND NOT ${isKeptSpend(sql)}
        LIMIT ${BATCH_SIZE}`,
      Effect.fnUntraced(function* ({ subagent_id, payload_json }) {
        const id = unnamed("task");
        const payload = yield* encode({
          ...pick(yield* decode(payload_json), TASK),
          ...KEPT,
          id,
          parentNodeId: "erased",
          providerThreadId: null,
          nativeTaskRef: null,
          prompt: "",
          title: null,
          result: null,
        });
        yield* sql`UPDATE orchestration_v2_projection_subagents
          SET subagent_id = ${id}, parent_node_id = 'erased', provider_thread_id = NULL,
            payload_json = ${payload}
          WHERE subagent_id = ${subagent_id}`;
      }),
    );
  });

  return { keepTurns, keepRuns };
};
