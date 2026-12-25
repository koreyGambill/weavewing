import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  // Replies used to wait for the whole thread, so these would all go out at once with old text.
  // A turn that this restart just cut can still be read again, so its request stays open.
  yield* sql`
    UPDATE thread_reply_requests
    SET delivered_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE delivered_at IS NULL AND message_id IN (
      SELECT messages.message_id
      FROM orchestration_v2_projection_messages AS messages
      JOIN orchestration_v2_projection_runs AS runs ON runs.run_id = messages.run_id
      WHERE runs.status IN ('completed', 'failed')
        OR runs.completed_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-10 minutes')
    )
  `;
});
