import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/** Comments on chat messages and their question, reply and answer entries, per owner thread. */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS orchestration_v2_projection_comments (
      thread_id TEXT NOT NULL,
      comment_id TEXT NOT NULL,
      comment_number INTEGER NOT NULL,
      check_state TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      PRIMARY KEY (thread_id, comment_id)
    )
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS orchestration_v2_projection_comment_entries (
      thread_id TEXT NOT NULL,
      comment_id TEXT NOT NULL,
      ordinal INTEGER NOT NULL,
      kind TEXT NOT NULL,
      author_kind TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      PRIMARY KEY (thread_id, comment_id, ordinal)
    )
  `;
  yield* sql`CREATE INDEX IF NOT EXISTS orchestration_v2_projection_comments_fork_idx ON orchestration_v2_projection_comments(json_extract(payload_json, '$.check.forkThreadId'))`;
});
