import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/** The last answer under each post that the user has seen. Answers already there count as seen. */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE notifications ADD COLUMN answers_seen_through INTEGER NOT NULL DEFAULT 0`;
  yield* sql`UPDATE notifications SET answers_seen_through = (
      SELECT max(id) FROM channel_replies WHERE notification_id = notifications.id
    ) WHERE id IN (SELECT notification_id FROM channel_replies)`;
});
