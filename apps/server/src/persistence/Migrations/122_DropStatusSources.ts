import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// Status sources were removed; their automations and alerts no longer decode.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`DELETE FROM scheduled_task_webhook_deliveries WHERE task_id IN (
    SELECT task_id FROM scheduled_tasks
    WHERE json_valid(schedule_json)
      AND json_extract(schedule_json, '$.type') = 'event'
      AND json_extract(schedule_json, '$.event') = 'status_transition')`;
  yield* sql`DELETE FROM scheduled_tasks
    WHERE json_valid(schedule_json)
      AND json_extract(schedule_json, '$.type') = 'event'
      AND json_extract(schedule_json, '$.event') = 'status_transition'`;
  yield* sql`DELETE FROM notifications
    WHERE json_valid(source_json) AND json_extract(source_json, '$.kind') = 'status-source'`;
});
