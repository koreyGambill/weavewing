import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/** What each rebuild folded a thread's comments into, and the rebuild running now. */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS orchestration_v2_projection_comment_bases (
      thread_id TEXT NOT NULL,
      base_id TEXT NOT NULL,
      base_number INTEGER NOT NULL,
      status TEXT NOT NULL,
      fork_thread_id TEXT,
      updated_at TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      PRIMARY KEY (thread_id, base_id)
    )
  `;
  yield* sql`CREATE INDEX IF NOT EXISTS orchestration_v2_projection_comment_bases_fork_idx ON orchestration_v2_projection_comment_bases(fork_thread_id)`;
});
