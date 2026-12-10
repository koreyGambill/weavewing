import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE scheduled_tasks ADD COLUMN wake INTEGER NOT NULL DEFAULT 0`;
  // Agents set their own one-time runs and waits as automations before wakes existed.
  yield* sql`UPDATE scheduled_tasks SET wake = 1
    WHERE created_by = 'agent'
      AND thread_id IS NOT NULL
      AND (json_extract(schedule_json, '$.type') = 'once'
        OR json_extract(schedule_json, '$.wakeWhen') IS NOT NULL)`;
  // A wake that has fired or can no longer fire has nothing left to show.
  yield* sql`DELETE FROM scheduled_tasks
    WHERE wake = 1 AND (enabled = 0 OR next_run_at IS NULL)`;
});
