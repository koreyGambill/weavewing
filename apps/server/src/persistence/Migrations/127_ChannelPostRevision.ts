import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE channels ADD COLUMN posts_revision INTEGER NOT NULL DEFAULT 0`;
  yield* sql`CREATE TRIGGER notifications_revision_insert AFTER INSERT ON notifications
    BEGIN
      UPDATE channels SET posts_revision = posts_revision + 1 WHERE id = NEW.channel_id;
    END`;
  // The insert trigger assigns channel_sequence with an UPDATE, but the insertion already counts.
  yield* sql`CREATE TRIGGER notifications_revision_update AFTER UPDATE ON notifications
    WHEN OLD.channel_sequence IS NOT NULL
    BEGIN
      UPDATE channels SET posts_revision = posts_revision + 1
        WHERE id IN (OLD.channel_id, NEW.channel_id);
    END`;
  yield* sql`CREATE TRIGGER notifications_revision_delete AFTER DELETE ON notifications
    BEGIN
      UPDATE channels SET posts_revision = posts_revision + 1 WHERE id = OLD.channel_id;
    END`;
});
