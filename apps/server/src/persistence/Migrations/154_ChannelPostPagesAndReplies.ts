import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // The HTML page a feed post shows in place of its text, as a reference to its stored file. However
  // a post is deleted, the trigger lists its file in channel_page_removals for the server to remove.
  yield* sql`ALTER TABLE notifications ADD COLUMN page_json TEXT`;
  yield* sql`CREATE TABLE channel_page_removals (attachment_id TEXT PRIMARY KEY)`;
  yield* sql`CREATE TRIGGER notifications_delete_page AFTER DELETE ON notifications
    WHEN CASE WHEN json_valid(OLD.page_json)
      THEN json_extract(OLD.page_json, '$.attachmentId') IS NOT NULL ELSE 0 END
    BEGIN
      INSERT OR IGNORE INTO channel_page_removals (attachment_id)
        VALUES (json_extract(OLD.page_json, '$.attachmentId'));
    END`;
  // Answers under a feed post, which leave with the post they belong to.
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
