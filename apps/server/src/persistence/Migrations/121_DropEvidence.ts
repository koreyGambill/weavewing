import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * Evidence is gone: drops the landing, QA, QA number and done prompt tables that 102 and 115-117
 * made, with their indexes, and takes QA rows and counts off each thread's waiting mirror, since
 * a waiting item can no longer be QA. Safe to run again.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // evidence_qa references evidence_landings, so it goes first.
  for (const index of [
    "idx_evidence_landings_landed",
    "idx_evidence_landings_thread",
    "idx_evidence_landings_qa_thread",
    "idx_evidence_qa_state",
    "evidence_prompts_run_idx",
    "evidence_prompts_message_idx",
  ])
    yield* sql`DROP INDEX IF EXISTS ${sql(index)}`;
  for (const table of ["evidence_qa_refs", "evidence_prompts", "evidence_qa", "evidence_landings"])
    yield* sql`DROP TABLE IF EXISTS ${sql(table)}`;
  yield* sql`UPDATE orchestration_v2_projection_threads
    SET payload_json = json_set(payload_json, '$.waiting', json((
      SELECT json_group_array(json(item.value))
      FROM json_each(payload_json, '$.waiting') AS item
      WHERE json_extract(item.value, '$.kind') IS NOT 'qa')))
    WHERE CASE WHEN json_valid(payload_json) THEN
      NOT EXISTS (
        SELECT 1 FROM json_each(payload_json, '$.waiting') AS item
        WHERE item.value IS NOT NULL AND NOT json_valid(item.value)
      ) AND EXISTS (
        SELECT 1 FROM json_each(payload_json, '$.waiting') AS item
        WHERE CASE WHEN json_valid(item.value) THEN json_extract(item.value, '$.kind') = 'qa' END
      ) END`;
  yield* sql`UPDATE orchestration_v2_projection_threads
    SET payload_json = json_remove(payload_json, '$.waitingCounts.qa')
    WHERE json_valid(payload_json)
      AND json_type(payload_json, '$.waitingCounts.qa') IS NOT NULL`;
});
