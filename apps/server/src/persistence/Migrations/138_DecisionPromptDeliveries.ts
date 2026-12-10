import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE decision_prompt_deliveries (
      provider_thread_id TEXT NOT NULL,
      native_thread_id TEXT NOT NULL,
      compaction_ordinal INTEGER NOT NULL,
      fingerprint TEXT NOT NULL,
      PRIMARY KEY (provider_thread_id, native_thread_id)
    )
  `;
});
