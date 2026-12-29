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
    need_by_json TEXT,
    worker_thread_id TEXT,
    worker_failed_run_id TEXT,
    opened_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    loud_at TEXT NOT NULL,
    ended_at TEXT,
    ended_by_json TEXT
  )`;
  yield* sql`CREATE UNIQUE INDEX idx_incidents_open ON incidents(channel_id, incident_key)
    WHERE ended_at IS NULL`;
  yield* sql`CREATE INDEX idx_incidents_ended ON incidents(ended_at) WHERE ended_at IS NOT NULL`;
  // Every turn that starts or fails asks whether its thread is on an incident.
  yield* sql`CREATE INDEX idx_incidents_worker ON incidents(worker_thread_id)
    WHERE ended_at IS NULL AND worker_thread_id IS NOT NULL`;
  yield* sql`CREATE TRIGGER channels_delete_incidents AFTER DELETE ON channels
    BEGIN
      DELETE FROM incidents WHERE channel_id = OLD.id;
    END`;
  // Urgent alerts that still wait for the user keep their place at the top of the app: the newest
  // for each key, and the ten newest of each sender, whom the first line of the key names.
  yield* sql`INSERT INTO incidents (
      id, channel_id, channel_sequence, incident_key, title, summary, said_by_json,
      opened_at, updated_at, loud_at
    ) SELECT 'incident:' || n.id, n.channel_id, n.channel_sequence, n.dedupe_key, n.title,
      substr(trim(coalesce(n.body, '')), 1, 600), n.source_json, n.created_at, n.updated_at, n.updated_at
    FROM (
      SELECT *, row_number() OVER (
        PARTITION BY substr(dedupe_key, 1, instr(dedupe_key, char(10)))
        ORDER BY updated_at DESC, channel_sequence DESC
      ) AS place FROM (
    SELECT n.*, row_number() OVER (
        PARTITION BY n.dedupe_key ORDER BY n.updated_at DESC, n.channel_sequence DESC
      ) AS repeated
    FROM notifications n JOIN channels c ON c.id = n.channel_id
    WHERE c.slug = 'alerts' AND n.severity = 'critical'
      AND n.read_at IS NULL AND n.dismissed_at IS NULL
      AND (n.verification_json IS NULL OR CASE WHEN json_valid(n.verification_json) THEN
        json_extract(n.verification_json, '$.status') IN ('confirmed', 'unverified') ELSE 0 END)
      ) WHERE repeated = 1
    ) n WHERE place <= 10`;
});
