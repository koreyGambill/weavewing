// @effect-diagnostics nodeBuiltinImport:off
import * as NodeCrypto from "node:crypto";

import type { ThreadId } from "@weave/contracts";
import * as NodeSqliteClient from "@weave/shared/nodeSqliteClient";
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

type Within = <A, E, R>(work: Effect.Effect<A, E, R>) => Effect.Effect<A, E | SqlError, R>;

/**
 * What a thread has used stays when its words are erased: spending and the limits of automations
 * count it. The rows stay where their readers look, without words or the provider's own ids.
 */
export const make = (
  sql: SqlClient.SqlClient,
  options: {
    readonly marked: (threadId: ThreadId) => Statement.Fragment;
    readonly overwriting: Within;
    /** For a batch that changes messages, which the search index follows. */
    readonly overwritingMessages: Within;
    readonly rest: Effect.Effect<void>;
  },
) => {
  const { marked, overwriting, overwritingMessages, rest } = options;

  /** Empties one batch after another until none is left, each only while the mark is there. */
  const inBatches = Effect.fn("KeptSpend.inBatches")(function* <Row, E, R, E2, R2>(
    threadId: ThreadId,
    read: Effect.Effect<ReadonlyArray<Row>, E, R>,
    empty: (row: Row) => Effect.Effect<unknown, E2, R2>,
    within: Within = overwriting,
  ) {
    for (;;) {
      const count = yield* within(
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

  const emptiedTurn = (stored: Stored, ids: Stored, more: Stored = {}) =>
    encode({
      ...pick(stored, TURN),
      ...KEPT,
      ...ids,
      nodeId: "erased",
      nativeTurnRef: null,
      ...more,
    });

  const emptyReport = Effect.fn("KeptSpend.emptyReport")(function* (sequence: number, ids: Stored) {
    const [row] = yield* sql<{ readonly payload_json: string }>`
      SELECT payload_json FROM orchestration_events WHERE sequence = ${sequence}`;
    if (row === undefined) return;
    const report = yield* decode(row.payload_json);
    const { tokenUsage, nativeTurnRef } = report as {
      readonly tokenUsage?: Stored;
      readonly nativeTurnRef?: { readonly driver: string } | null;
    };
    const payload = yield* emptiedTurn(report, ids, {
      ...(tokenUsage === undefined ? {} : { tokenUsage: pick(tokenUsage, REPORT) }),
      nativeTurnRef: nativeTurnRef
        ? { driver: nativeTurnRef.driver, nativeId: null, strength: "none" }
        : null,
    });
    yield* sql`UPDATE orchestration_events
      SET event_id = ${unnamed("event")}, payload_json = ${payload}, metadata_json = '{}'
      WHERE sequence = ${sequence}`;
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
    // Found for all turns at once, because each search reads every event of the thread.
    const reports = yield* sql<{
      readonly sequence: number;
      readonly turn: string;
      readonly id: string | null;
      readonly session: string;
    }>`
      SELECT event.sequence, turn.provider_turn_id AS turn,
        json_extract(turn.payload_json, '$.unnamed') AS id, turn.provider_thread_id AS session
      FROM orchestration_events AS event
      JOIN orchestration_v2_projection_provider_turns AS turn
        ON turn.provider_turn_id = json_extract(event.payload_json, '$.id')
      WHERE event.aggregate_kind = 'thread' AND event.stream_id = ${threadId}
        AND event.event_type = 'provider-turn.updated'
        AND turn.thread_id = ${threadId}
        AND json_extract(turn.payload_json, '$.turnTokenUsage') IS NULL
        AND json_extract(event.payload_json, '$.erased') IS NOT 1`.pipe(NodeSqliteClient.readOnly);
    const takeFrom = <Item>(items: ReadonlyArray<Item>) => {
      let next = 0;
      return Effect.sync(() => items.slice(next, (next += BATCH_SIZE)));
    };
    // The reports go first. They take the turn's new id, which waits in its row, so a stop in
    // between doesn't part them.
    const ids = new Map(reports.map(({ turn, id }) => [turn, id ?? unnamed("turn")]));
    yield* inBatches(
      threadId,
      takeFrom([...new Set(reports.flatMap(({ turn, id }) => (id === null ? [turn] : [])))]),
      (turn) => sql`UPDATE orchestration_v2_projection_provider_turns
        SET payload_json = json_set(payload_json, '$.unnamed', ${ids.get(turn)!})
        WHERE provider_turn_id = ${turn}`,
    );
    yield* inBatches(threadId, takeFrom(reports), ({ sequence, turn, session }) =>
      emptyReport(sequence, { id: ids.get(turn)!, providerThreadId: session }),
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
      Effect.fnUntraced(function* (row) {
        const stored = yield* decode(row.payload_json);
        const id = typeof stored.unnamed === "string" ? stored.unnamed : unnamed("turn");
        const payload = yield* emptiedTurn(stored, {
          id,
          providerThreadId: row.provider_thread_id,
        });
        yield* sql`UPDATE orchestration_v2_projection_provider_turns
          SET provider_turn_id = ${id}, node_id = 'erased', payload_json = ${payload}
          WHERE provider_turn_id = ${row.provider_turn_id}`;
      }),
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
   * What else counts of the runs after `afterRun`, or of all: the models that a provider's own
   * helpers ran on, by which the turns are priced. For a thread that an automation ran in also who
   * started each run and every helper, because its limits go by that.
   */
  const keepRuns = Effect.fn("KeptSpend.keepRuns")(function* (
    threadId: ThreadId,
    afterRun: number,
  ) {
    const automated = yield* sql`SELECT 1
      WHERE ${threadId} LIKE 'automation-thread:%'
        OR EXISTS (SELECT 1 FROM scheduled_tasks WHERE thread_id = ${threadId})
        OR EXISTS (SELECT 1 FROM scheduled_task_runs WHERE thread_id = ${threadId})`;
    const isAutomated = automated.length > 0;
    const later =
      afterRun < 0
        ? sql`1`
        : sql`run_id IN (SELECT run_id FROM orchestration_v2_projection_runs
      WHERE thread_id = ${threadId} AND ordinal > ${afterRun})`;
    if (isAutomated) {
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
        overwritingMessages,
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
    }
    yield* inBatches(
      threadId,
      sql<{ readonly subagent_id: string; readonly payload_json: string }>`
        SELECT subagent_id, payload_json FROM orchestration_v2_projection_subagents
        WHERE thread_id = ${threadId} AND ${later} AND NOT ${isKeptSpend(sql)}
          AND ${
            isAutomated
              ? sql`1`
              : sql`origin = 'provider_native' AND json_extract(payload_json, '$.model') IS NOT NULL`
          }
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
