import type { ThreadId } from "@weave/contracts";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

/**
 * A run fork shows its source's history through the fork run without copying it, and every run fork
 * below it shows that history too. Returns the last source run live forks show, with and without
 * `leavingForkId`.
 */
export const lastRunsShown =
  (sql: SqlClient.SqlClient) => (threadId: ThreadId, leavingForkId: ThreadId) =>
    sql<{ with_fork: number | null; without_fork: number | null }>`
    WITH RECURSIVE showing(thread_id, deleted_at, through) AS (
      SELECT fork.thread_id, fork.deleted_at, fork_run.ordinal
      FROM orchestration_v2_projection_context_transfers AS transfer
      JOIN orchestration_v2_projection_threads AS fork
        ON fork.thread_id = transfer.target_thread_id
      JOIN orchestration_v2_projection_runs AS fork_run
        ON fork_run.run_id = json_extract(fork.payload_json, '$.forkedFrom.runId')
      WHERE transfer.source_thread_id = ${threadId}
        AND transfer.type = 'fork'
        AND fork_run.thread_id = ${threadId}
        AND json_extract(fork.payload_json, '$.forkedFrom.type') = 'run'
        AND json_extract(fork.payload_json, '$.forkedFrom.threadId') = ${threadId}
        AND json_extract(fork.payload_json, '$.lineage.sideChat') IS NOT 1
      UNION
      SELECT child.thread_id, child.deleted_at, showing.through
      FROM showing
      JOIN orchestration_v2_projection_context_transfers AS transfer
        ON transfer.source_thread_id = showing.thread_id AND transfer.type = 'fork'
      JOIN orchestration_v2_projection_threads AS child
        ON child.thread_id = transfer.target_thread_id
      WHERE json_extract(child.payload_json, '$.forkedFrom.type') = 'run'
        AND json_extract(child.payload_json, '$.forkedFrom.threadId') = showing.thread_id
        AND json_extract(child.payload_json, '$.lineage.sideChat') IS NOT 1
    )
    SELECT
      MAX(through) AS with_fork,
      MAX(CASE WHEN thread_id <> ${leavingForkId} THEN through END) AS without_fork
    FROM showing
    WHERE deleted_at IS NULL
  `.pipe(Effect.map((rows) => rows[0] ?? { with_fork: null, without_fork: null }));
