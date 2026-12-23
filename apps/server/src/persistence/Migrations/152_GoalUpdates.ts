import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // A null thread is the user. A null delivery is still owed.
  yield* sql`
    CREATE TABLE orchestration_goal_updates (
      update_id INTEGER PRIMARY KEY AUTOINCREMENT,
      thread_id TEXT,
      sequence INTEGER NOT NULL,
      occurred_at TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      delivery_id TEXT
    )
  `;
  yield* sql`
    CREATE INDEX idx_orchestration_goal_updates_delivery
      ON orchestration_goal_updates (delivery_id, thread_id)
  `;
  // The delivery id is the id of its message.
  yield* sql`
    CREATE TABLE orchestration_goal_update_deliveries (
      delivery_id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      starts INTEGER NOT NULL,
      text TEXT NOT NULL,
      summary TEXT NOT NULL,
      sent_at TEXT
    )
  `;
  yield* sql`
    CREATE INDEX idx_orchestration_goal_update_deliveries_thread
      ON orchestration_goal_update_deliveries (thread_id, created_at)
  `;
  yield* sql`
    CREATE INDEX idx_orchestration_goal_update_deliveries_unsent
      ON orchestration_goal_update_deliveries (created_at)
      WHERE sent_at IS NULL
  `;
});
