import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE pending_provider_switches (
      thread_id TEXT PRIMARY KEY,
      plan_id TEXT NOT NULL,
      draft_fingerprint TEXT NOT NULL,
      history_revision TEXT NOT NULL,
      proposal_json TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('awaiting_consent', 'sending'))
    )
  `;
});
