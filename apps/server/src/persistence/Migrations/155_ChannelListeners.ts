import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Messages that reached the channel's listening thread since a person last wrote there.
  yield* sql`ALTER TABLE channels ADD COLUMN listener_messages INTEGER NOT NULL DEFAULT 0`;
  // The same messages, counted towards the limit of a thread that listens to several feeds.
  yield* sql`ALTER TABLE channels ADD COLUMN listener_thread_messages INTEGER NOT NULL DEFAULT 0`;
  // The listening thread that messages from outside this machine may wake; null for none.
  yield* sql`ALTER TABLE channels ADD COLUMN listener_outside_thread_id TEXT`;
  // Posts and answers that tasks still have to hear about, stored with the message itself.
  yield* sql`CREATE TABLE channel_wakes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    channel_id TEXT NOT NULL,
    wake_json TEXT NOT NULL
  )`;
  yield* sql`CREATE TRIGGER channels_delete_wakes AFTER DELETE ON channels
    BEGIN
      DELETE FROM channel_wakes WHERE channel_id = OLD.id;
    END`;
  // Work from outside this machine wrote or changed the task, so its runs count as outside too.
  yield* sql`ALTER TABLE scheduled_tasks ADD COLUMN from_outside INTEGER NOT NULL DEFAULT 0`;
  // The listening thread a post reached, and the thread it was passed to.
  yield* sql`ALTER TABLE notifications ADD COLUMN taken_json TEXT`;
  // The listening thread a message did not wake, because that thread may do more than its author.
  yield* sql`ALTER TABLE notifications ADD COLUMN refused_by TEXT`;
  yield* sql`ALTER TABLE channel_replies ADD COLUMN refused_by TEXT`;
});
