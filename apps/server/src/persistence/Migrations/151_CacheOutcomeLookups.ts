import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE INDEX orchestration_v2_projection_provider_turns_completed_idx
      ON orchestration_v2_projection_provider_turns(thread_id, completed_at DESC, started_at DESC, provider_turn_id DESC)
      WHERE completed_at IS NOT NULL
  `;
});
