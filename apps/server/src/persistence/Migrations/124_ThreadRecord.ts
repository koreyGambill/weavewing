import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE thread_record_revisions (
      sequence INTEGER PRIMARY KEY,
      thread_id TEXT NOT NULL,
      entry_id TEXT NOT NULL,
      position INTEGER NOT NULL,
      is_current INTEGER NOT NULL,
      retired INTEGER NOT NULL,
      expires_at_ms INTEGER,
      recorded_at_ms INTEGER NOT NULL,
      payload_json TEXT NOT NULL
    )
  `;
  yield* sql`CREATE INDEX thread_record_history_idx ON thread_record_revisions(thread_id, sequence)`;
  yield* sql`CREATE INDEX thread_record_entry_history_idx ON thread_record_revisions(thread_id, entry_id, sequence)`;
  yield* sql`CREATE UNIQUE INDEX thread_record_current_idx
    ON thread_record_revisions(thread_id, position) WHERE is_current = 1`;
  yield* sql`CREATE UNIQUE INDEX thread_record_current_entry_idx
    ON thread_record_revisions(thread_id, entry_id) WHERE is_current = 1`;
  yield* sql`CREATE INDEX thread_record_open_idx
    ON thread_record_revisions(thread_id, position) WHERE is_current = 1 AND retired = 0`;
  yield* sql`
    CREATE TABLE thread_record_inheritance (
      thread_id TEXT PRIMARY KEY
    )
  `;
  yield* sql`
    CREATE TABLE thread_record_prompt_deliveries (
      provider_thread_id TEXT NOT NULL,
      native_thread_id TEXT NOT NULL,
      compaction_ordinal INTEGER,
      pending_compaction_ref TEXT,
      PRIMARY KEY (provider_thread_id, native_thread_id)
    )
  `;
});
