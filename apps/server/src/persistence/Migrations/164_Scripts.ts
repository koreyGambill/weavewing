import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE script_folders (
    path TEXT PRIMARY KEY,
    added_at TEXT NOT NULL
  )`;
  // Files without a header that the user listed by hand.
  yield* sql`CREATE TABLE script_entries (
    path TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    output_file TEXT
  )`;
  // Only a script's newest run keeps its output. The process and its start time tell what a crashed
  // server left running from an unrelated process that got the same number later.
  yield* sql`CREATE TABLE script_runs (
    id TEXT PRIMARY KEY,
    path TEXT NOT NULL,
    automation_id TEXT,
    started_at TEXT NOT NULL,
    ended_at TEXT,
    state TEXT NOT NULL,
    exit_code INTEGER,
    error TEXT,
    fingerprint TEXT NOT NULL,
    output TEXT,
    output_cut INTEGER NOT NULL DEFAULT 0,
    process_id INTEGER,
    process_started TEXT
  )`;
  yield* sql`CREATE INDEX idx_script_runs_path ON script_runs(path, started_at DESC)`;
  yield* sql`CREATE INDEX idx_script_runs_open ON script_runs(id) WHERE ended_at IS NULL`;
});
