import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE connection_attempts (
      attempt_id INTEGER PRIMARY KEY AUTOINCREMENT,
      occurred_at TEXT NOT NULL,
      transport TEXT NOT NULL,
      method TEXT NOT NULL,
      route TEXT NOT NULL,
      outcome TEXT NOT NULL,
      status INTEGER NOT NULL,
      detail TEXT,
      session_id TEXT,
      client_address TEXT,
      device_type TEXT NOT NULL,
      user_agent TEXT
    )
  `;
});
