import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE link_mentions ADD COLUMN label TEXT`;
  yield* sql`
    CREATE TRIGGER link_index_user_attachments_update
    AFTER UPDATE OF payload_json ON orchestration_v2_projection_messages
    WHEN new.role = 'user' AND new.streaming = 0
      AND (CASE WHEN json_valid(old.payload_json) THEN json_extract(old.payload_json, '$.attachments') END)
        IS NOT (CASE WHEN json_valid(new.payload_json) THEN json_extract(new.payload_json, '$.attachments') END)
    BEGIN
      INSERT INTO link_index_pending (message_id)
      SELECT new.message_id
      WHERE NOT EXISTS (SELECT 1 FROM link_index_pending WHERE message_id = new.message_id);
    END
  `;
});
