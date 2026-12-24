import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// Recovery runs before the server answers. In a database that grew for weeks the rows of one table
// lie apart, so each page it reads is a disk read of its own. These hold just what it looks for.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_runs_checkpoint_pending_idx
    ON orchestration_v2_projection_runs(thread_id)
    WHERE CASE WHEN status = 'completed' AND json_valid(payload_json)
      THEN json_extract(payload_json, '$.checkpointPending') IS 1
      ELSE 0 END
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_provider_threads_unsettled_idx
    ON orchestration_v2_projection_provider_threads(provider_thread_id, thread_id, owner_node_id)
    WHERE status = 'active'
      OR CASE WHEN json_valid(payload_json)
        THEN json_array_length(payload_json, '$.pendingBackgroundTasks') > 0
        ELSE 0 END
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_subagents_live_native_idx
    ON orchestration_v2_projection_subagents(thread_id)
    WHERE origin = 'provider_native' AND status IN ('pending', 'running', 'waiting')
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_subagents_without_result_idx
    ON orchestration_v2_projection_subagents(child_thread_id, subagent_id)
    WHERE CASE WHEN json_valid(payload_json)
      THEN json_extract(payload_json, '$.origin') = 'app_owned'
        AND json_extract(payload_json, '$.result') IS NULL
      ELSE 0 END
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_context_transfers_subagent_result_idx
    ON orchestration_v2_projection_context_transfers(source_thread_id, target_thread_id)
    WHERE type = 'subagent_result'
  `;
});
