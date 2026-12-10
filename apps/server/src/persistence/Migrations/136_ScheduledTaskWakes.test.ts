import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@weave/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../Migrations.ts";

const layer = it.layer(NodeSqliteClient.layer({ filename: ":memory:" }));

layer("136_ScheduledTaskWakes", (it) => {
  it.effect("flags agents' pending one-offs as wakes, clears only successful spent ones", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 133 });
      const once = { type: "once", runAt: "2026-12-10T14:00:00.000Z" };
      const wait = {
        type: "interval",
        everyMs: 60_000,
        wakeWhen: { type: "task_finished", task: "review" },
      };
      const rows = [
        // id, schedule, createdBy, threadId, enabled, nextRunAt, lastRunStatus
        ["pending-once", once, "agent", "thread", 1, "2026-12-10T14:00:00.000Z", "never"],
        ["pending-wait", wait, "agent", "thread", 1, "2026-12-09T10:00:00.000Z", "never"],
        ["fired-once", once, "agent", "thread", 1, null, "succeeded"],
        ["fired-wait", wait, "agent", "thread", 0, null, "succeeded"],
        ["paused-once", once, "agent", "thread", 0, null, "never"],
        ["failed-once", once, "agent", "thread", 1, null, "failed"],
        ["user-once", once, "user", "thread", 1, null, "succeeded"],
        ["unbound-once", once, "agent", null, 1, null, "succeeded"],
        ["agent-rule", { type: "interval", everyMs: 60_000 }, "agent", "thread", 1, null, "never"],
        [
          "checkin-wait",
          { ...wait, checkin: true },
          "agent",
          "thread",
          1,
          "2026-12-09T10:00:00.000Z",
          "never",
        ],
        [
          "idle-wait",
          { ...wait, idleCheckin: true },
          "agent",
          "thread",
          1,
          "2026-12-09T10:00:00.000Z",
          "never",
        ],
        [
          "always-wait",
          { ...wait, alwaysRun: true },
          "agent",
          "thread",
          1,
          "2026-12-09T10:00:00.000Z",
          "never",
        ],
        ["granted-once", once, "agent", "thread", 1, "2026-12-10T14:00:00.000Z", "never"],
        ["reviewer-once", once, "agent", "thread", 1, "2026-12-10T14:00:00.000Z", "never"],
      ] as const;
      for (const [taskId, schedule, createdBy, threadId, enabled, nextRunAt, status] of rows) {
        yield* sql`INSERT INTO scheduled_tasks (task_id, title, prompt, enabled, schedule_json,
            project_id, thread_id, workspace_strategy_json, model_selection_json, runtime_mode,
            interaction_mode, created_by, creation_source, created_at, updated_at,
            next_run_at, last_run_status, run_count, thread_mode)
          VALUES (${taskId}, 't', 'p', ${enabled}, ${JSON.stringify(schedule)}, 'project',
            ${threadId}, '{}', '{}', 'full-access', 'default', ${createdBy}, 'mcp',
            '2026-12-01', '2026-12-01', ${nextRunAt}, ${status}, 0,
            ${threadId === null ? "new_thread" : "continue"})`;
      }
      yield* sql`UPDATE scheduled_tasks SET grant_json = '{"maxRunsPerHour":1}' WHERE task_id = 'granted-once'`;
      yield* sql`UPDATE scheduled_tasks SET agent_json = '{"type":"review"}' WHERE task_id = 'reviewer-once'`;
      yield* runMigrations();
      assert.deepStrictEqual(
        yield* sql`SELECT task_id, wake FROM scheduled_tasks ORDER BY task_id`,
        [
          { task_id: "agent-rule", wake: 0 },
          { task_id: "always-wait", wake: 0 },
          { task_id: "checkin-wait", wake: 0 },
          { task_id: "failed-once", wake: 0 },
          { task_id: "granted-once", wake: 0 },
          { task_id: "idle-wait", wake: 0 },
          { task_id: "paused-once", wake: 0 },
          { task_id: "pending-once", wake: 1 },
          { task_id: "pending-wait", wake: 1 },
          { task_id: "reviewer-once", wake: 0 },
          { task_id: "unbound-once", wake: 0 },
          { task_id: "user-once", wake: 0 },
        ],
      );
    }),
  );
});
