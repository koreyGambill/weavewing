import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE scheduled_tasks ADD COLUMN wake INTEGER NOT NULL DEFAULT 0`;
  // Before wakes, agents set their one-time runs and waits on their own thread as automations.
  const agentOneOff = sql`created_by = 'agent'
    AND thread_id IS NOT NULL
    AND thread_mode = 'continue'
    AND json_valid(schedule_json)
    AND (json_extract(schedule_json, '$.type') = 'once'
      OR json_extract(schedule_json, '$.wakeWhen') IS NOT NULL)
    AND grant_json IS NULL
    AND agent_json IS NULL
    AND json_extract(schedule_json, '$.checkin') IS NULL
    AND json_extract(schedule_json, '$.idleCheckin') IS NULL
    AND json_extract(schedule_json, '$.alwaysRun') IS NULL`;
  // A row with limits, a reviewer or check-in rules is an automation, so it stays one.
  // One that ran and cannot fire again has nothing left to show.
  yield* sql`DELETE FROM scheduled_tasks
    WHERE ${agentOneOff} AND last_run_status = 'succeeded'
      AND (enabled = 0 OR next_run_at IS NULL)`;
  // One that can still fire becomes a wake. Paused or failed ones stay automations, so the user
  // still sees and manages them where they did.
  yield* sql`UPDATE scheduled_tasks SET wake = 1
    WHERE ${agentOneOff} AND enabled = 1 AND next_run_at IS NOT NULL`;
});
