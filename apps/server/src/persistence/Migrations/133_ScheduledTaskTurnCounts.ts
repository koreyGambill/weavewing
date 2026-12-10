import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Turns counted toward an every-N-turns trigger since it last fired.
  yield* sql`ALTER TABLE scheduled_tasks ADD COLUMN turn_count INTEGER NOT NULL DEFAULT 0`;
  // When a thread's turn was last counted without firing, so pruning can date that row.
  yield* sql`ALTER TABLE scheduled_task_event_subjects ADD COLUMN last_event_at TEXT`;
});
