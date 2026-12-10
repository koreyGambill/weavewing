import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// standard_channels records the built-in channels the server has created once, so one the owner
// deletes is not created again.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE channels ADD COLUMN subscriptions_json TEXT`;
  yield* sql`ALTER TABLE notifications ADD COLUMN event_json TEXT`;
  yield* sql`CREATE TABLE standard_channels (slug TEXT PRIMARY KEY, created_at TEXT NOT NULL)`;
});
