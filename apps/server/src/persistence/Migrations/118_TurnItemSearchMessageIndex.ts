import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE INDEX orchestration_v2_projection_turn_items_search_message_idx
    ON orchestration_v2_projection_turn_items(
      run_id, CAST(json_extract(payload_json, '$.messageId') AS TEXT)
    )
    WHERE run_id IS NOT NULL
      AND json_valid(payload_json)
      AND CAST(json_extract(payload_json, '$.messageId') AS TEXT) IS NOT NULL
      AND json_extract(payload_json, '$.inputIntent') IS NOT 'queued_turn'
  `;
});
