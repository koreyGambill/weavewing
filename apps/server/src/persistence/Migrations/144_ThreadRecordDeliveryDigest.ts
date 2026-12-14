import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // A digest of the record text a conversation last received, so a change in what applies to the
  // thread, an empty record included, reaches it before the next compaction. NULL for deliveries
  // recorded before digests; builds that predate it never read or write the column.
  yield* sql`ALTER TABLE thread_record_prompt_deliveries ADD COLUMN record_digest TEXT`;
});
