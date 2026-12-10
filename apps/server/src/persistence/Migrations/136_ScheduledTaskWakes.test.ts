import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@weave/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../Migrations.ts";

const layer = it.layer(NodeSqliteClient.layer({ filename: ":memory:" }));

layer("136_ScheduledTaskWakes", (it) => {
  it.effect("turns agents' pending one-offs into wakes and clears spent ones", () =>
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
        ["pending-once", once, "agent", "thread", 1, "2026-12-10T14:00:00.000Z"],
        ["pending-wait", wait, "agent", "thread", 1, "2026-12-09T10:00:00.000Z"],
        ["fired-once", once, "agent", "thread", 1, null],
        ["fired-wait", wait, "agent", "thread", 0, null],
        ["user-once", once, "user", "thread", 1, null],
        ["unbound-once", once, "agent", null, 1, null],
        ["agent-rule", { type: "interval", everyMs: 60_000 }, "agent", "thread", 1, null],
      ] as const;
      for (const [taskId, schedule, createdBy, threadId, enabled, nextRunAt] of rows) {
        yield* sql`INSERT INTO scheduled_tasks (task_id, title, prompt, enabled, schedule_json,
            project_id, thread_id, workspace_strategy_json, model_selection_json, runtime_mode,
            interaction_mode, created_by, creation_source, created_at, updated_at,
            next_run_at, last_run_status, run_count)
          VALUES (${taskId}, 't', 'p', ${enabled}, ${JSON.stringify(schedule)}, 'project',
            ${threadId}, '{}', '{}', 'full-access', 'default', ${createdBy}, 'mcp',
            '2026-12-01', '2026-12-01', ${nextRunAt}, 'never', 0)`;
      }
      yield* runMigrations();
      assert.deepStrictEqual(
        yield* sql`SELECT task_id, wake FROM scheduled_tasks ORDER BY task_id`,
        [
          { task_id: "agent-rule", wake: 0 },
          { task_id: "pending-once", wake: 1 },
          { task_id: "pending-wait", wake: 1 },
          { task_id: "unbound-once", wake: 0 },
          { task_id: "user-once", wake: 0 },
        ],
      );
    }),
  );
});
