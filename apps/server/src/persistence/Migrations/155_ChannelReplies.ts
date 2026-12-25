import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/** Answers under a feed post. They leave with the post they belong to. */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE channel_replies (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    notification_id TEXT NOT NULL,
    source_json TEXT NOT NULL,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`;
  yield* sql`CREATE INDEX idx_channel_replies_notification ON channel_replies(notification_id, id)`;
  yield* sql`CREATE TRIGGER notifications_delete_replies AFTER DELETE ON notifications
    BEGIN
      DELETE FROM channel_replies WHERE notification_id = OLD.id;
    END`;
  yield* sql`CREATE TRIGGER channel_replies_revise_posts AFTER INSERT ON channel_replies
    BEGIN
      UPDATE channels SET posts_revision = posts_revision + 1
        WHERE id = (SELECT channel_id FROM notifications WHERE id = NEW.notification_id);
    END`;
});
