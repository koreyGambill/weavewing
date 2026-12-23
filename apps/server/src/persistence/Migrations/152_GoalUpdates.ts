import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // An update without a delivery is still owed.
  yield* sql`
    CREATE TABLE orchestration_goal_updates (
      update_id INTEGER PRIMARY KEY AUTOINCREMENT,
      thread_id TEXT NOT NULL,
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
  // The delivery id is the id of its message, and the position orders deliveries.
  yield* sql`
    CREATE TABLE orchestration_goal_update_deliveries (
      position INTEGER PRIMARY KEY AUTOINCREMENT,
      delivery_id TEXT NOT NULL UNIQUE,
      thread_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      starts INTEGER NOT NULL,
      sent_at TEXT
    )
  `;
  yield* sql`
    CREATE INDEX idx_orchestration_goal_update_deliveries_thread
      ON orchestration_goal_update_deliveries (thread_id, position)
  `;
  yield* sql`
    CREATE INDEX idx_orchestration_goal_update_deliveries_unsent
      ON orchestration_goal_update_deliveries (position)
      WHERE sent_at IS NULL
  `;
});
