import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE channels (
    id TEXT PRIMARY KEY,
    slug TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    unread_dot TEXT NOT NULL DEFAULT 'bell-and-list',
    notify TEXT NOT NULL DEFAULT 'never',
    history_days INTEGER NOT NULL DEFAULT 90,
    raise_bell INTEGER NOT NULL DEFAULT 0,
    must_acknowledge INTEGER NOT NULL DEFAULT 0,
    read_through INTEGER NOT NULL DEFAULT 0,
    last_sequence INTEGER NOT NULL DEFAULT 0
  )`;
  yield* sql`INSERT INTO channels (id, slug, name, notify, raise_bell, must_acknowledge)
    VALUES ('00000000-0000-4000-8000-000000000001', 'alerts', 'Alerts', 'every-post', 1, 1)`;
  yield* sql`ALTER TABLE notifications ADD COLUMN channel_id TEXT NOT NULL
    DEFAULT '00000000-0000-4000-8000-000000000001'`;
  yield* sql`ALTER TABLE notifications ADD COLUMN channel_sequence INTEGER`;
  yield* sql`ALTER TABLE notifications ADD COLUMN source_url TEXT`;
  yield* sql`ALTER TABLE notifications ADD COLUMN source_label TEXT`;
  yield* sql`ALTER TABLE notifications ADD COLUMN outcome TEXT NOT NULL DEFAULT 'none'`;
  yield* sql`ALTER TABLE notifications ADD COLUMN flagged INTEGER NOT NULL DEFAULT 0`;
  yield* sql`ALTER TABLE notifications ADD COLUMN acknowledged_by TEXT`;
  yield* sql`UPDATE notifications SET channel_sequence = rowid`;
  yield* sql`UPDATE channels SET last_sequence = coalesce(
    (SELECT max(channel_sequence) FROM notifications), 0
  ) WHERE slug = 'alerts'`;
  yield* sql`CREATE UNIQUE INDEX idx_notifications_channel_sequence
    ON notifications(channel_id, channel_sequence)`;
  yield* sql`CREATE TRIGGER notifications_assign_channel_sequence
    AFTER INSERT ON notifications
    BEGIN
      UPDATE channels SET last_sequence = last_sequence + 1 WHERE id = NEW.channel_id;
      UPDATE notifications SET channel_sequence = (
        SELECT last_sequence FROM channels WHERE id = NEW.channel_id
      ) WHERE id = NEW.id;
    END`;
  yield* sql`CREATE TRIGGER channels_delete_notifications AFTER DELETE ON channels
    BEGIN
      DELETE FROM notifications WHERE channel_id = OLD.id;
    END`;
});
