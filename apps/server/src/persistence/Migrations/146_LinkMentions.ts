import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * The links index: one row per link a settled message names, rebuilt from the messages table.
 * Triggers queue each settled or edited message, and the messages of a thread whose workspace
 * moves, in link_index_pending for the indexer, and
 * link_index_state version 0 makes the indexer backfill every message on its first run.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // AUTOINCREMENT so a re-indexed message never reuses an id an open page already counted.
  yield* sql`
    CREATE TABLE link_mentions (
      mention_id INTEGER PRIMARY KEY AUTOINCREMENT,
      message_id TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      run_id TEXT,
      role TEXT NOT NULL,
      ordinal INTEGER NOT NULL,
      kind TEXT NOT NULL,
      target TEXT NOT NULL,
      link_key TEXT NOT NULL,
      line INTEGER,
      end_line INTEGER,
      occurred_at TEXT NOT NULL
    )
  `;
  yield* sql`CREATE UNIQUE INDEX link_mentions_message_idx ON link_mentions(message_id, ordinal)`;
  // One thread's links group by key, and a key's latest mention in the thread is one seek.
  yield* sql`CREATE INDEX link_mentions_thread_idx ON link_mentions(thread_id, link_key, occurred_at)`;
  yield* sql`CREATE INDEX link_mentions_occurred_idx ON link_mentions(occurred_at)`;
  yield* sql`CREATE INDEX link_mentions_key_idx ON link_mentions(link_key, occurred_at)`;
  yield* sql`CREATE TABLE link_index_pending (message_id TEXT PRIMARY KEY) WITHOUT ROWID`;
  yield* sql`
    CREATE TABLE link_index_state (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      version INTEGER NOT NULL,
      backfill_after TEXT
    )
  `;
  yield* sql`INSERT INTO link_index_state (id, version, backfill_after) VALUES (1, 0, '')`;
  // Not INSERT OR IGNORE: a trigger takes the conflict policy of the projection's upsert,
  // so a message queued twice before the indexer runs would fail the projection write.
  yield* sql`
    CREATE TRIGGER link_index_message_insert
    AFTER INSERT ON orchestration_v2_projection_messages
    WHEN new.streaming = 0
    BEGIN
      INSERT INTO link_index_pending (message_id)
      SELECT new.message_id
      WHERE NOT EXISTS (SELECT 1 FROM link_index_pending WHERE message_id = new.message_id);
    END
  `;
  // Streaming deltas rewrite the row many times a second; queue it only when it settles,
  // starts streaming again, or what the index derives from it changes. json_valid keeps a
  // malformed payload writable, as the payload indexes do.
  yield* sql`
    CREATE TRIGGER link_index_message_update
    AFTER UPDATE ON orchestration_v2_projection_messages
    WHEN (old.streaming = 0 OR new.streaming = 0)
      AND (
        old.streaming IS NOT new.streaming
        OR old.role IS NOT new.role
        OR old.thread_id IS NOT new.thread_id
        OR old.run_id IS NOT new.run_id
        OR old.created_at IS NOT new.created_at
        OR (CASE WHEN json_valid(old.payload_json) THEN json_extract(old.payload_json, '$.text') END)
          IS NOT (CASE WHEN json_valid(new.payload_json) THEN json_extract(new.payload_json, '$.text') END)
      )
    BEGIN
      INSERT INTO link_index_pending (message_id)
      SELECT new.message_id
      WHERE NOT EXISTS (SELECT 1 FROM link_index_pending WHERE message_id = new.message_id);
    END
  `;
  yield* sql`
    CREATE TRIGGER link_index_message_delete
    AFTER DELETE ON orchestration_v2_projection_messages
    BEGIN
      DELETE FROM link_mentions WHERE message_id = old.message_id;
      DELETE FROM link_index_pending WHERE message_id = old.message_id;
    END
  `;
  // File links resolve against the thread's worktree or its project's root and are keyed by
  // project, so moving either re-queues the thread's settled messages.
  yield* sql`
    CREATE TRIGGER link_index_thread_workspace_update
    AFTER UPDATE ON orchestration_v2_projection_threads
    WHEN old.project_id IS NOT new.project_id
      OR (CASE WHEN json_valid(old.payload_json) THEN json_extract(old.payload_json, '$.worktreePath') END)
        IS NOT (CASE WHEN json_valid(new.payload_json) THEN json_extract(new.payload_json, '$.worktreePath') END)
    BEGIN
      INSERT INTO link_index_pending (message_id)
      SELECT messages.message_id FROM orchestration_v2_projection_messages AS messages
      WHERE messages.thread_id = new.thread_id
        AND messages.streaming = 0
        AND NOT EXISTS (
          SELECT 1 FROM link_index_pending WHERE message_id = messages.message_id
        );
    END
  `;
  yield* sql`
    CREATE TRIGGER link_index_project_root_update
    AFTER UPDATE ON projection_projects
    WHEN old.workspace_root IS NOT new.workspace_root
    BEGIN
      INSERT INTO link_index_pending (message_id)
      SELECT messages.message_id
      FROM orchestration_v2_projection_threads AS threads
      JOIN orchestration_v2_projection_messages AS messages
        ON messages.thread_id = threads.thread_id
      WHERE threads.project_id = new.project_id
        AND messages.streaming = 0
        AND NOT EXISTS (
          SELECT 1 FROM link_index_pending WHERE message_id = messages.message_id
        );
    END
  `;
});
