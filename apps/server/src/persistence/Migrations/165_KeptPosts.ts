import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // A post that an automation keeps up to date: which one, when its content is from, and when and
  // why a later run could not renew it.
  yield* sql`ALTER TABLE notifications ADD COLUMN kept_by TEXT`;
  yield* sql`ALTER TABLE notifications ADD COLUMN kept_at TEXT`;
  yield* sql`ALTER TABLE notifications ADD COLUMN kept_failed_at TEXT`;
  yield* sql`ALTER TABLE notifications ADD COLUMN kept_problem TEXT`;
  yield* sql`CREATE UNIQUE INDEX idx_notifications_kept ON notifications(kept_by)
    WHERE kept_by IS NOT NULL`;
  // The page a kept post showed before goes the way of a deleted post's page.
  yield* sql`CREATE TRIGGER notifications_replace_page AFTER UPDATE OF page_json ON notifications
    WHEN CASE WHEN json_valid(OLD.page_json) THEN json_extract(OLD.page_json, '$.attachmentId')
      IS NOT CASE WHEN json_valid(NEW.page_json)
        THEN json_extract(NEW.page_json, '$.attachmentId') END ELSE 0 END
    BEGIN
      INSERT OR IGNORE INTO channel_page_removals (attachment_id)
        SELECT json_extract(OLD.page_json, '$.attachmentId')
        WHERE json_extract(OLD.page_json, '$.attachmentId') IS NOT NULL;
    END`;
  // Without its automation a kept post is an ordinary one, which its feed lets go in time.
  yield* sql`CREATE TRIGGER scheduled_tasks_release_kept_post AFTER DELETE ON scheduled_tasks
    BEGIN
      UPDATE notifications SET kept_by = NULL, kept_failed_at = NULL, kept_problem = NULL WHERE kept_by = OLD.task_id;
    END`;
});
