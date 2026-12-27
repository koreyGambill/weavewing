import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// The settlement sweep runs every minute and needs only threads nobody settled, archived or
// deleted: a few percent of a long-used database. The store's query repeats this condition.
// Its columns stay the same through a running thread's frequent updates. The first one tells
// unreadable records apart, so the sweep can pass over them and still name them in the log.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_threads_unsettled_idx
    ON orchestration_v2_projection_threads(json_valid(payload_json), thread_id)
    WHERE deleted_at IS NULL AND CASE WHEN json_valid(payload_json)
      THEN json_extract(payload_json, '$.archivedAt') IS NULL
        AND json_extract(payload_json, '$.settledOverride') IS NULL
      ELSE 1 END
  `;
});
