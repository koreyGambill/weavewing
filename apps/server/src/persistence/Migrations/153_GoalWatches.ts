import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE orchestration_goal_updates ADD COLUMN chain_json TEXT NOT NULL DEFAULT '[]'`;
  yield* sql`ALTER TABLE orchestration_goal_updates ADD COLUMN held INTEGER NOT NULL DEFAULT 0`;
  yield* sql`
    ALTER TABLE orchestration_goal_update_deliveries
      ADD COLUMN chain_json TEXT NOT NULL DEFAULT '[]'
  `;
  yield* sql`
    CREATE TABLE orchestration_user_goal_updates (
      update_id INTEGER PRIMARY KEY AUTOINCREMENT,
      goal_id TEXT NOT NULL,
      sequence INTEGER NOT NULL,
      occurred_at TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      delivered_at TEXT
    )
  `;
  yield* sql`
    CREATE INDEX idx_orchestration_user_goal_updates_pending
      ON orchestration_user_goal_updates (occurred_at)
      WHERE delivered_at IS NULL
  `;
});
