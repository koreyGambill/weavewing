import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * `seen` says where a single post differs from the read position: 1 for read, a negative number for
 * marked as unread. Saved posts become bookmarks, which can be to-dos. Triggers keep `flagged` and
 * `kept_by` in step with them, by which older builds save a post and spare it from a channel's limits.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE notifications ADD COLUMN seen INTEGER`;
  yield* sql`ALTER TABLE channels ADD COLUMN marks_revision INTEGER NOT NULL DEFAULT 0`;
  yield* sql`CREATE INDEX idx_notifications_seen ON notifications(channel_id, channel_sequence)
    WHERE seen IS NOT NULL`;
  // The channel list says which posts are read. Clients need not load the posts again for it.
  yield* sql`DROP TRIGGER notifications_revision_update`;
  yield* sql`CREATE TRIGGER notifications_revision_update AFTER UPDATE ON notifications
    WHEN OLD.channel_sequence IS NOT NULL AND OLD.seen IS NEW.seen
      AND (OLD.kept_by IS NEW.kept_by OR coalesce(OLD.kept_by, NEW.kept_by) NOT GLOB 'mark:*')
    BEGIN
      UPDATE channels SET posts_revision = posts_revision + 1
        WHERE id IN (OLD.channel_id, NEW.channel_id);
    END`;
  yield* sql`INSERT INTO message_bookmarks
    (bookmark_id, thread_id, message_id, passage_key, role, excerpt, anchor_json, todo, flagged_at)
    SELECT lower(hex(randomblob(16))), 'channel:' || channel_id,
      'channel-post:' || channel_id || ':' || channel_sequence, '', 'assistant',
      substr(title, 1, 200), NULL, 0, updated_at
    FROM notifications WHERE flagged = 1 AND channel_sequence IS NOT NULL
    ON CONFLICT (thread_id, message_id, passage_key) DO NOTHING`;

  // `kept_at` stays empty, so that no app takes the post for one that an automation keeps.
  const kept = (post: string) => `EXISTS (SELECT 1 FROM message_bookmarks
    WHERE thread_id = 'channel:' || ${post}.channel_id AND done_at IS NULL
      AND message_id = 'channel-post:' || ${post}.channel_id || ':' || ${post}.channel_sequence)`;
  yield* sql.unsafe(`UPDATE notifications SET kept_by = 'mark:' || id
    WHERE kept_by IS NULL AND channel_sequence IS NOT NULL AND ${kept("notifications")}`);
  // An automation that ends lets go of its post, which the user may have marked.
  yield* sql.unsafe(`CREATE TRIGGER notifications_released_mark AFTER UPDATE OF kept_by ON notifications
    WHEN NEW.kept_by IS NULL AND NEW.channel_sequence IS NOT NULL AND ${kept("NEW")}
    BEGIN
      UPDATE notifications SET kept_by = 'mark:' || id, kept_at = NULL WHERE id = NEW.id;
    END`);

  // A list of marks says which of them lost their post, however it went.
  yield* sql`CREATE TRIGGER notifications_delete_marked AFTER DELETE ON notifications
    WHEN EXISTS (SELECT 1 FROM message_bookmarks WHERE thread_id = 'channel:' || OLD.channel_id
      AND message_id = 'channel-post:' || OLD.channel_id || ':' || OLD.channel_sequence)
    BEGIN
      UPDATE channels SET marks_revision = marks_revision + 1 WHERE id = OLD.channel_id;
    END`;

  // Each changes only what differs, so neither calls the other again. A to-do changes nothing in
  // `flagged`, but the update tells clients to load the post again.
  yield* sql`CREATE TRIGGER notifications_flagged_bookmark AFTER UPDATE OF flagged ON notifications
    WHEN NEW.channel_sequence IS NOT NULL AND OLD.flagged <> NEW.flagged
    BEGIN
      DELETE FROM message_bookmarks WHERE NEW.flagged = 0 AND todo = 0
        AND thread_id = 'channel:' || NEW.channel_id
        AND message_id = 'channel-post:' || NEW.channel_id || ':' || NEW.channel_sequence;
      UPDATE message_bookmarks SET todo = 0, done_at = NULL WHERE NEW.flagged = 1 AND todo = 1
        AND thread_id = 'channel:' || NEW.channel_id
        AND message_id = 'channel-post:' || NEW.channel_id || ':' || NEW.channel_sequence;
      INSERT INTO message_bookmarks
        (bookmark_id, thread_id, message_id, passage_key, role, excerpt, todo, flagged_at)
        SELECT lower(hex(randomblob(16))), 'channel:' || NEW.channel_id,
          'channel-post:' || NEW.channel_id || ':' || NEW.channel_sequence, '', 'assistant',
          substr(NEW.title, 1, 200), 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE NEW.flagged = 1 AND NOT EXISTS (SELECT 1 FROM message_bookmarks
          WHERE thread_id = 'channel:' || NEW.channel_id
            AND message_id = 'channel-post:' || NEW.channel_id || ':' || NEW.channel_sequence);
    END`;
  for (const [event, row] of [
    ["INSERT", "NEW"],
    ["UPDATE OF todo, done_at, note, remind_at", "NEW"],
    ["DELETE", "OLD"],
  ] as const) {
    const saved = `EXISTS (SELECT 1 FROM message_bookmarks
      WHERE thread_id = ${row}.thread_id AND message_id = ${row}.message_id AND todo = 0)`;
    const post = `channel_id = substr(${row}.thread_id, 9)
      AND channel_sequence = CAST(substr(${row}.message_id,
        length('channel-post:' || substr(${row}.thread_id, 9) || ':') + 1) AS INTEGER)`;
    yield* sql.unsafe(`CREATE TRIGGER message_bookmarks_flagged_${event.slice(0, 6).toLowerCase()}
      AFTER ${event} ON message_bookmarks WHEN ${row}.message_id GLOB 'channel-post:*'
      BEGIN
        UPDATE notifications SET flagged = ${saved}
          WHERE ${post} AND (${row}.todo = 1 OR flagged <> ${saved});
        UPDATE notifications SET kept_by = 'mark:' || id
          WHERE ${post} AND kept_by IS NULL AND ${kept("notifications")};
        UPDATE notifications SET kept_by = NULL
          WHERE ${post} AND kept_by GLOB 'mark:*' AND NOT ${kept("notifications")};
        UPDATE channels SET marks_revision = marks_revision + 1
          WHERE id = substr(${row}.thread_id, 9);
      END`);
  }
});
