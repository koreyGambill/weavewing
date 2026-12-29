import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// Every turn start looks for the thread's earlier `/compact` and `/goal` messages. Without this it
// reads each message the user ever sent there, each a disk read of its own in a large database.
// The characters are those JavaScript's `trim` removes; the store's query repeats this condition.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_messages_slash_idx
    ON orchestration_v2_projection_messages(thread_id, created_at, message_id)
    WHERE role = 'user' AND CASE WHEN json_valid(payload_json)
      THEN substr(ltrim(json_extract(payload_json, '$.text'), char(9, 10, 11, 12, 13, 32, 160, 5760,
        8192, 8193, 8194, 8195, 8196, 8197, 8198, 8199, 8200, 8201, 8202, 8232, 8233, 8239, 8287,
        12288, 65279)), 1, 1) = '/'
      ELSE 0 END
  `;
});
