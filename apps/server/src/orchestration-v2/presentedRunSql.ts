import {
  IDLE_COMPACTION_TEXT,
  ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE,
} from "@weave/contracts";
import type * as SqlClient from "effect/sql/SqlClient";
import type * as Statement from "effect/sql/Statement";

/** Mirrors idleCompactionOf, including JavaScript trim whitespace, for a message row alias. */
export const isIdleCompactionMessage = (sql: SqlClient.SqlClient, alias: string) => {
  const payload = sql.literal(`${alias}.payload_json`);
  return sql`(
    ${sql.literal(`${alias}.role`)} = 'user'
    AND lower(trim(json_extract(${payload}, '$.text'),
      char(9, 10, 11, 12, 13, 32, 160, 5760, 8192, 8193, 8194, 8195,
        8196, 8197, 8198, 8199, 8200, 8201, 8202, 8232, 8233, 8239, 8287, 12288, 65279)
    )) = ${IDLE_COMPACTION_TEXT}
    AND coalesce(json_array_length(${payload}, '$.attachments'), 0) = 0
    AND (
      json_extract(${payload}, '$.idleCompaction') IS NOT NULL
      OR (
        json_extract(${payload}, '$.createdBy') = 'agent'
        AND json_extract(${payload}, '$.creationSource') = 'server'
      )
    )
  )`;
};

/** Mirrors isSilentRunForShell for a run row alias: an idle compaction the user never sees. */
export const isSilentShellRun = (sql: SqlClient.SqlClient, alias: string) => {
  const run = sql.literal(alias);
  return sql`(
    ${run}.status <> 'failed'
    AND EXISTS (
      SELECT 1 FROM orchestration_v2_projection_messages prompt
      WHERE prompt.message_id = json_extract(${run}.payload_json, '$.userMessageId')
        AND ${isIdleCompactionMessage(sql, "prompt")}
    ) AND NOT EXISTS (
      SELECT 1 FROM orchestration_v2_projection_turn_items compaction
      WHERE compaction.thread_id = ${run}.thread_id AND compaction.run_id = ${run}.run_id
        AND compaction.type = 'compaction'
        AND compaction.status = 'failed'
    )
  )`;
};

/** The newest run not held or outlived before it started, matching latestUnheldRun. */
export const presentedShellRunId = (sql: SqlClient.SqlClient, threadId: Statement.Fragment) => sql`(
  SELECT candidate.run_id
  FROM orchestration_v2_projection_runs candidate
  WHERE candidate.thread_id = ${threadId}
    AND NOT (
      candidate.status = 'queued'
      AND json_extract(candidate.payload_json, '$.queueHeld') IS 1
    )
    AND NOT (
      candidate.status = 'cancelled'
      AND json_extract(candidate.payload_json, '$.startedAt') IS NULL
      AND candidate.completed_at IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM orchestration_v2_projection_runs earlier
        WHERE earlier.thread_id = candidate.thread_id
          AND earlier.ordinal < candidate.ordinal
          AND earlier.status <> 'queued'
          AND NOT ${isSilentShellRun(sql, "earlier")}
          AND (
            earlier.completed_at IS NULL
            OR julianday(earlier.completed_at) >= julianday(candidate.completed_at)
          )
      )
    )
    AND NOT ${isSilentShellRun(sql, "candidate")}
  ORDER BY candidate.ordinal DESC, candidate.run_id DESC
  LIMIT 1
)`;

/** Why a restart holds a thread's message, matching threadMessageHeldByRestart; no row when none is. */
export const messageHeldByRestart = (sql: SqlClient.SqlClient, threadId: Statement.Fragment) => sql`
  SELECT json_extract(r.payload_json, '$.heldByRestart')
  FROM orchestration_v2_projection_runs r
    INDEXED BY orchestration_v2_projection_runs_thread_status_idx
  JOIN orchestration_v2_projection_messages message
    ON message.message_id = json_extract(r.payload_json, '$.userMessageId')
    AND message.thread_id = r.thread_id
  WHERE r.thread_id = ${threadId} AND r.status = 'queued'
    AND json_extract(r.payload_json, '$.queueHeld') IS 1
    AND json_extract(r.payload_json, '$.heldByRestart') IS NOT NULL
    AND json_extract(message.payload_json, '$.scheduledTaskId') IS NULL
    AND (
      json_extract(message.payload_json, '$.createdBy') IS 'user'
      OR json_extract(r.payload_json, '$.heldByRestart') IS 'maybe-received'
      OR NOT EXISTS (
        SELECT 1 FROM orchestration_v2_projection_runs active
        WHERE active.thread_id = r.thread_id
          AND (active.status IN ('preparing', 'starting', 'running', 'waiting')
            OR json_extract(active.payload_json, '$.checkpointPending') IS 1)
      )
    )
  ORDER BY coalesce(json_extract(r.payload_json, '$.queuePosition'), r.ordinal)
  LIMIT 1
`;

/** Matches runMessageNeverSent in threadWork, for a run row alias; null without a run. */
export const runMessageNeverSent = (sql: SqlClient.SqlClient, alias: string) => {
  const run = sql.literal(alias);
  return sql`(
    ${run}.status = 'failed'
    AND EXISTS (
      SELECT 1 FROM orchestration_v2_projection_messages own
      WHERE own.message_id = json_extract(${run}.payload_json, '$.userMessageId')
        AND own.thread_id = ${run}.thread_id
        AND json_extract(own.payload_json, '$.createdBy') IS 'user'
        AND json_extract(own.payload_json, '$.scheduledTaskId') IS NULL
    )
    AND EXISTS (
      SELECT 1 FROM orchestration_v2_projection_turn_items unprepared
      WHERE unprepared.thread_id = ${run}.thread_id AND unprepared.run_id = ${run}.run_id
        AND unprepared.type = 'error' AND unprepared.status = 'failed'
        AND json_extract(unprepared.payload_json, '$.failure.code')
          = ${ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE}
    )
  )`;
};

/**
 * Whether a restart cut the run off for good: recovery left its notice, and no continuation of it
 * is still to come. The caller leaves out a run the user had stopped before.
 */
export const runCutOffByRestart = (sql: SqlClient.SqlClient, alias: "presented") => {
  const run = sql.literal(alias);
  return sql`(
    ${run}.status IN ('interrupted', 'cancelled')
    AND EXISTS (
      SELECT 1 FROM orchestration_v2_projection_turn_items notice
      WHERE notice.thread_id = ${run}.thread_id AND notice.run_id = ${run}.run_id
        AND notice.type = 'system_notice'
        AND notice.turn_item_id GLOB '*:signal:server-recovery'
    )
    AND NOT EXISTS (
      SELECT 1 FROM orchestration_v2_effect_outbox continuation
      WHERE continuation.effect_id = 'effect:restart-continuation:' || ${run}.run_id
        AND continuation.status IN ('pending', 'running')
    )
  )`;
};
