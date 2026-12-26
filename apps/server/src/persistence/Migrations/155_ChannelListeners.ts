import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Messages that reached the channel's listening thread since a person last wrote there.
  yield* sql`ALTER TABLE channels ADD COLUMN listener_messages INTEGER NOT NULL DEFAULT 0`;
  // The listening thread a post reached, and the thread it was passed to.
  yield* sql`ALTER TABLE notifications ADD COLUMN taken_json TEXT`;
});
