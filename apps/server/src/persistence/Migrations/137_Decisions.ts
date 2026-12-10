import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // AUTOINCREMENT so a decision number is never given out twice.
  yield* sql`
    CREATE TABLE decisions (
      number INTEGER PRIMARY KEY AUTOINCREMENT,
      source_thread_id TEXT NOT NULL,
      state TEXT NOT NULL,
      scope_kind TEXT NOT NULL,
      scope_target TEXT,
      expires_at_ms INTEGER,
      payload_json TEXT NOT NULL
    )
  `;
  yield* sql`CREATE INDEX decisions_source_thread_idx ON decisions(source_thread_id, number)`;
  yield* sql`CREATE INDEX decisions_in_force_idx
    ON decisions(scope_kind, scope_target) WHERE state = 'confirmed'`;
});
