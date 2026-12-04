import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../Migrations.ts";

const layer = it.layer(NodeSqliteClient.layer({ filename: ":memory:" }));

layer("110_TurnItemInlineWorkOutput", (it) => {
  it.effect("flags existing inline tools and backfills task filings on upgrade", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 109 });
      const rows: ReadonlyArray<readonly [string, string, object, number]> = [
        ["delegate", "dynamic_tool", { toolName: "mcp__t3_code__delegate_task" }, 1],
        ["html", "dynamic_tool", { toolName: "x", output: { htmlRender: {} } }, 1],
        ["mcp-app", "dynamic_tool", { toolName: "x", output: { t3McpApp: {} } }, 1],
        ["image", "dynamic_tool", { toolName: "view_image", viewedImagePath: "/a.png" }, 1],
        ["send", "dynamic_tool", { toolName: "mcp__t3-code__send_to_user" }, 1],
        ["sent", "dynamic_tool", { toolName: "execute", output: '{"sentMessage":"Hi"}' }, 1],
        ["task", "dynamic_tool", { toolName: "list_update", output: { filedTasks: ["T1"] } }, 0],
        [
          "wrapped-task",
          "dynamic_tool",
          { toolName: "mcp__t3_code__list_rewrite", output: '{"filedTasks":["T2"]}' },
          0,
        ],
        [
          "failed-task",
          "dynamic_tool",
          { toolName: "list_update", output: { isError: true, filedTasks: ["T3"] } },
          0,
        ],
        ["unrelated", "dynamic_tool", { toolName: "search", output: { filedTasks: ["T4"] } }, 0],
        ["plain", "dynamic_tool", { toolName: "mcp__docs__search", output: "ok" }, 0],
        ["command", "command_execution", { output: "htmlRender" }, 0],
      ];
      for (const [id, type, payload] of rows) {
        yield* sql`
          INSERT INTO orchestration_v2_projection_turn_items (
            turn_item_id, thread_id, ordinal, type, status, updated_at, payload_json
          ) VALUES (
            ${id}, 'thread-1', 0, ${type}, 'completed', '2026-11-01T00:00:00.000Z',
            ${JSON.stringify({ type, ...payload })}
          )
        `;
      }

      yield* runMigrations({ toMigrationInclusive: 110 });
      const flagged = yield* sql<{ readonly turn_item_id: string; readonly inline: number }>`
        SELECT turn_item_id, inline_work_output AS inline
        FROM orchestration_v2_projection_turn_items
      `;
      assert.deepStrictEqual(
        new Map(flagged.map((row) => [row.turn_item_id, row.inline])),
        new Map(rows.map(([id, , , inline]) => [id, inline])),
      );
      yield* runMigrations({ toMigrationInclusive: 120 });
      const backfilled = yield* sql<{ readonly turn_item_id: string }>`
        SELECT turn_item_id FROM orchestration_v2_projection_turn_items
        WHERE inline_work_output = 1
      `;
      assert.deepStrictEqual(
        backfilled.map((row) => row.turn_item_id).sort(),
        [
          ...rows.filter(([, , , inline]) => inline === 1).map(([id]) => id),
          "task",
          "wrapped-task",
        ].sort(),
      );
    }),
  );
});
