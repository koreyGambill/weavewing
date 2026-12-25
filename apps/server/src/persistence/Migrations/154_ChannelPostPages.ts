import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/** The HTML page a feed post shows in place of its text, as a reference to its stored file. */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE notifications ADD COLUMN page_json TEXT`;
});
