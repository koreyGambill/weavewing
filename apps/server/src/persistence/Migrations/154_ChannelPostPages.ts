import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * The HTML page a feed post shows in place of its text, as a reference to its stored file. However
 * a post is deleted, the trigger lists its file in `channel_page_removals` for the server to remove.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE notifications ADD COLUMN page_json TEXT`;
  yield* sql`CREATE TABLE channel_page_removals (attachment_id TEXT PRIMARY KEY)`;
  yield* sql`CREATE TRIGGER notifications_delete_page AFTER DELETE ON notifications
    WHEN OLD.page_json IS NOT NULL
    BEGIN
      INSERT OR IGNORE INTO channel_page_removals (attachment_id)
        VALUES (json_extract(OLD.page_json, '$.attachmentId'));
    END`;
});
