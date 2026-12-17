import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * Override history pages newest first through the rare revisions that carry an override change,
 * so a page no longer scans every ordinary revision. The WHERE must match `ThreadRecord.activity`'s
 * filter term for term, or SQLite will not use the index.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE INDEX IF NOT EXISTS thread_record_override_activity_idx
    ON thread_record_revisions(sequence DESC)
    WHERE json_extract(payload_json, '$.overrideChange.action') IS NOT NULL
  `;
});
