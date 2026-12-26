import type * as SqlClient from "effect/sql/SqlClient";

/**
 * Clients send Stop without a reason; server callers acting for an agent
 * always set one, so a missing reason means a person stopped the run.
 */
export const USER_STOP_REASON = "Stopped by user";
export const FORCE_STOP_REASON = "Force stopped by user";

/**
 * Null for a run nobody stopped, 1 for the user's own stop that came before it ended, else 0. One
 * Stop also marks every helper's last run, however long ago that ended.
 */
export const stoppedByUser = (sql: SqlClient.SqlClient, run: "presented" | "run") => sql`(
  SELECT MAX(
    json_extract(stop_request.payload_json, '$.message')
      IN (${USER_STOP_REASON}, ${FORCE_STOP_REASON})
    AND json_extract(stop_request.payload_json, '$.startedAt')
      <= COALESCE(${sql.literal(run)}.completed_at, '9999')
  )
  FROM orchestration_v2_projection_turn_items stop_request
    INDEXED BY orchestration_v2_projection_turn_items_stop_request_idx
  WHERE stop_request.thread_id = ${sql.literal(run)}.thread_id
    AND stop_request.run_id = ${sql.literal(run)}.run_id
    AND stop_request.type = 'run_interrupt_request'
)`;
