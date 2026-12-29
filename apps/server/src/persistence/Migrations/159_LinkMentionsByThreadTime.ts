import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// The library pages through one thread's mentions by time. The index from before is by link, so each
// page sorted all of the thread's mentions first.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE INDEX IF NOT EXISTS link_mentions_thread_time_idx
    ON link_mentions(thread_id, occurred_at, mention_id)
  `;
});
