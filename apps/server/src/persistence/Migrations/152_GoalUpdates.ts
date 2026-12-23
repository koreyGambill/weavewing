import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE orchestration_goal_updates (
      update_id INTEGER PRIMARY KEY AUTOINCREMENT,
      thread_id TEXT NOT NULL,
      goal_id TEXT NOT NULL,
      sequence INTEGER NOT NULL,
      occurred_at TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      delivery_id TEXT
    )
  `;
  yield* sql`
    CREATE INDEX idx_orchestration_goal_updates_pending
      ON orchestration_goal_updates (thread_id)
      WHERE delivery_id IS NULL
  `;
  yield* sql`
    CREATE TABLE orchestration_goal_update_deliveries (
      delivery_id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      text TEXT NOT NULL,
      summary TEXT NOT NULL,
      sent_at TEXT
    )
  `;
  yield* sql`
    CREATE INDEX idx_orchestration_goal_update_deliveries_unsent
      ON orchestration_goal_update_deliveries (created_at)
      WHERE sent_at IS NULL
  `;
});
