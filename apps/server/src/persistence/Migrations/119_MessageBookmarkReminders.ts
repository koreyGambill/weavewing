import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/** When a bookmark's reminder is due. Servers before this ignore the column and never raise one. */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE message_bookmarks ADD COLUMN remind_at TEXT`;
  yield* sql`CREATE INDEX message_bookmarks_remind_idx ON message_bookmarks(remind_at)
    WHERE remind_at IS NOT NULL`;
});
