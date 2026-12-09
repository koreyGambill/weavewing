import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE INDEX idx_notifications_channel_unacknowledged
    ON notifications(channel_id) WHERE read_at IS NULL AND dismissed_at IS NULL`;
});
