import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Null means the built-in default: large and red for Alerts, off for every other feed.
  yield* sql`ALTER TABLE channels ADD COLUMN banner_json TEXT`;
  // What the user has to do about an alert, apart from its sender's own words.
  yield* sql`ALTER TABLE notifications ADD COLUMN need TEXT`;
  // An incident keeps its own text, because its post can be deleted or pruned while it is open.
  yield* sql`CREATE TABLE incidents (
    id TEXT PRIMARY KEY,
    channel_id TEXT NOT NULL,
    channel_sequence INTEGER NOT NULL,
    incident_key TEXT NOT NULL,
    title TEXT NOT NULL,
    summary TEXT NOT NULL,
    said_by_json TEXT NOT NULL,
    need TEXT,
    worker_thread_id TEXT,
    opened_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    loud_at TEXT NOT NULL,
    ended_at TEXT
  )`;
  yield* sql`CREATE UNIQUE INDEX idx_incidents_open ON incidents(channel_id, incident_key)
    WHERE ended_at IS NULL`;
  yield* sql`CREATE INDEX idx_incidents_ended ON incidents(ended_at) WHERE ended_at IS NOT NULL`;
  yield* sql`CREATE TRIGGER channels_delete_incidents AFTER DELETE ON channels
    BEGIN
      DELETE FROM incidents WHERE channel_id = OLD.id;
    END`;
  // Urgent alerts that still wait for the user keep their place at the top of the app.
  yield* sql`INSERT OR IGNORE INTO incidents (
      id, channel_id, channel_sequence, incident_key, title, summary, said_by_json,
      opened_at, updated_at, loud_at
    ) SELECT 'incident:' || n.id, n.channel_id, n.channel_sequence, n.dedupe_key, n.title,
      substr(trim(coalesce(n.body, '')), 1, 600), n.source_json, n.created_at, n.updated_at, n.updated_at
    FROM notifications n JOIN channels c ON c.id = n.channel_id
    WHERE c.slug = 'alerts' AND n.severity = 'critical'
      AND n.read_at IS NULL AND n.dismissed_at IS NULL
      AND (n.verification_json IS NULL OR CASE WHEN json_valid(n.verification_json) THEN
        json_extract(n.verification_json, '$.status') IN ('confirmed', 'unverified') ELSE 0 END)
    ORDER BY n.updated_at DESC`;
});
