import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// With a second profile, every agent's list or search and every search of the user first asks
// which threads belong elsewhere. The index answers that without opening a thread's record.
// Its columns repeat what profiles/homes.ts reads, and pass over a record nobody can read.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_threads_home_idx
    ON orchestration_v2_projection_threads(
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.homeProfileId') END,
      CASE WHEN json_valid(payload_json) THEN payload_json -> '$.shownInProfileIds' END,
      thread_id
    )
  `;
});
