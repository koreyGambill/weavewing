import type * as SqlClient from "effect/sql/SqlClient";

/**
 * Null for a run that nobody stopped, else when the user stopped it. Empty when someone else did,
 * or when it had ended before: one Stop also marks every helper's last run, however old.
 */
export const userStopTime = (sql: SqlClient.SqlClient, run: "presented" | "run") => sql`(
  SELECT MAX(CASE
    WHEN json_extract(stop_request.payload_json, '$.byUser')
      AND json_extract(stop_request.payload_json, '$.startedAt')
        <= COALESCE(${sql.literal(run)}.completed_at, '9999')
    THEN json_extract(stop_request.payload_json, '$.startedAt') ELSE '' END)
  FROM orchestration_v2_projection_turn_items stop_request
    INDEXED BY orchestration_v2_projection_turn_items_stop_request_idx
  WHERE stop_request.thread_id = ${sql.literal(run)}.thread_id
    AND stop_request.run_id = ${sql.literal(run)}.run_id
    AND stop_request.type = 'run_interrupt_request'
)`;
