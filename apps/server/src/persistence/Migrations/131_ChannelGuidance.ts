import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE channels ADD COLUMN guidance TEXT`;
  yield* sql`CREATE INDEX idx_notifications_channel_updated_at
    ON notifications(channel_id, updated_at DESC)`;
});
