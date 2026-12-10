import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // The compaction a conversation's channel guidance last covered, like compaction_ordinal for the record.
  yield* sql`ALTER TABLE thread_record_prompt_deliveries ADD COLUMN channel_guidance_ordinal INTEGER`;
  // A digest of the guidance text that conversation last received, so a change sends it again.
  yield* sql`ALTER TABLE thread_record_prompt_deliveries ADD COLUMN channel_guidance_digest TEXT`;
});
