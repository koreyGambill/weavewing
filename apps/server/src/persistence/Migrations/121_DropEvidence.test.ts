import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@weave/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../Migrations.ts";
import Migration0121 from "./121_DropEvidence.ts";

const layer = it.layer(NodeSqliteClient.layer({ filename: ":memory:" }));

layer("121_DropEvidence", (it) => {
  it.effect("drops the evidence tables and takes QA off waiting mirrors, and runs again", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 120 });
      const at = "2026-12-01T10:00:00.000Z";
      yield* sql`INSERT INTO evidence_landings (landing_id, thread_id, project_id, landed_at, record_json, updated_at)
        VALUES ('landing', 'lead', 'project', ${at}, '{"changes":[]}', ${at})`;
      const question = { kind: "question", ref: "Q1", key: "Q1", title: "Ship?", state: "open" };
      const task = { kind: "task", ref: "T1", key: "t1", title: "Rotate", state: "open" };
      const qa = { kind: "qa", ref: "QA1", key: "landing/a", title: "Toast", state: "problem" };
      for (const [id, payload] of [
        [
          "mixed",
          {
            waiting: [question, qa, task],
            waitingCounts: { question: 1, qa: 0, task: 1, live: 3 },
          },
        ],
        ["qa-only", { waiting: [qa], waitingCounts: { question: 0, qa: 1, task: 0 } }],
        ["none", { title: "kept" }],
      ] as const)
        yield* sql`INSERT INTO orchestration_v2_projection_threads (thread_id, project_id, title,
          default_provider, runtime_mode, interaction_mode, created_at, updated_at, payload_json)
          VALUES (${id}, 'project', ${id}, 'codex', 'full-access', 'default', ${at}, ${at},
            ${JSON.stringify(payload)})`;

      yield* runMigrations({ toMigrationInclusive: 121 });
      const read = () =>
        Effect.gen(function* () {
          const tables = yield* sql<{ readonly name: string }>`SELECT name FROM sqlite_master
            WHERE name LIKE '%evidence%' ORDER BY name`;
          const threads = yield* sql<{
            readonly thread_id: string;
            readonly payload_json: string;
          }>`SELECT thread_id, payload_json FROM orchestration_v2_projection_threads
            ORDER BY thread_id`;
          return {
            tables: tables.map((row) => row.name),
            threads: Object.fromEntries(
              threads.map((row) => [row.thread_id, JSON.parse(row.payload_json)]),
            ),
          };
        });
      const expected = {
        tables: [],
        threads: {
          mixed: { waiting: [question, task], waitingCounts: { question: 1, task: 1, live: 3 } },
          none: { title: "kept" },
          "qa-only": { waiting: [], waitingCounts: { question: 0, task: 0 } },
        },
      };
      assert.deepStrictEqual(yield* read(), expected);
      // Running it again changes nothing.
      yield* Migration0121;
      assert.deepStrictEqual(yield* read(), expected);
    }),
  );
});
