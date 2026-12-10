import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Turns counted toward an every-N-turns trigger, and the last one counted so a replay can't recount.
  yield* sql`ALTER TABLE scheduled_tasks ADD COLUMN turn_count INTEGER NOT NULL DEFAULT 0`;
  yield* sql`ALTER TABLE scheduled_tasks ADD COLUMN turn_count_key TEXT`;
});
