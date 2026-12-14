import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // The record entries a conversation last received, by thread, id and revision, so a change in
  // what applies to the thread reaches it before the next compaction and an entry that ends is
  // named once. NULL for deliveries from before; builds that predate it never use the column.
  yield* sql`ALTER TABLE thread_record_prompt_deliveries ADD COLUMN record_fingerprint TEXT`;
});
