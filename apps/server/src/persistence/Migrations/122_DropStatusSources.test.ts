import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@weave/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../Migrations.ts";

const layer = it.layer(NodeSqliteClient.layer({ filename: ":memory:" }));

layer("122_DropStatusSources", (it) => {
  it.effect("deletes status-source automations and alerts and keeps the rest", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 120 });
      const schedules = {
        status: { type: "event", event: "status_transition", statusSource: "ci" },
        settled: { type: "event", event: "thread_settled" },
        interval: { type: "interval", everyMs: 60_000 },
      };
      for (const [taskId, schedule] of Object.entries(schedules)) {
        yield* sql`INSERT INTO scheduled_tasks (task_id, title, prompt, enabled, schedule_json,
            project_id, workspace_strategy_json, model_selection_json, runtime_mode,
            interaction_mode, created_by, creation_source, created_at, updated_at,
            last_run_status, run_count)
          VALUES (${taskId}, 't', 'p', 1, ${JSON.stringify(schedule)}, 'project', '{}', '{}',
            'full-access', 'default', 'user', 'web', '2026-11-14', '2026-11-14', 'never', 0)`;
      }
      const sources = {
        status: { kind: "status-source", sourceId: "ci" },
        agent: { kind: "agent", threadId: "thread" },
      };
      for (const [id, source] of Object.entries(sources)) {
        yield* sql`INSERT INTO notifications (id, created_at, updated_at, severity, title,
            source_json, dedupe_key)
          VALUES (${id}, '2026-11-14', '2026-11-14', 'critical', 't', ${JSON.stringify(source)},
            ${id})`;
      }
      yield* runMigrations();
      const tasks = yield* sql<{ task_id: string }>`
        SELECT task_id FROM scheduled_tasks ORDER BY task_id`;
      const notifications = yield* sql<{ id: string }>`SELECT id FROM notifications ORDER BY id`;
      assert.deepStrictEqual(
        tasks.map((row) => row.task_id),
        ["interval", "settled"],
      );
      assert.deepStrictEqual(
        notifications.map((row) => row.id),
        ["agent"],
      );
    }),
  );
});
