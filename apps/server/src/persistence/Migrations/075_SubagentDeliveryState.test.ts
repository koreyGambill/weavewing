import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@weave/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../Migrations.ts";

it.effect.each([false, true])(
  "backfills readable subagents with malformed row present: %s",
  (damaged) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 74 });
      const payload = '{"completionDelivery":{"state":"pending"}}';
      const insert = (id: string, contents: string) => sql`
      INSERT INTO orchestration_v2_projection_subagents (
        subagent_id, thread_id, parent_node_id, provider, origin, status, updated_at, payload_json
      ) VALUES (${id}, 'thread:example', 'node:parent', 'codex', 'app_owned', 'completed',
        '2026-01-01T00:00:00.000Z', ${contents})`;
      yield* insert("subagent:readable", payload);
      yield* insert("subagent:no-delivery", "{}");
      if (damaged) yield* insert("subagent:damaged", "{");

      yield* runMigrations({ toMigrationInclusive: 75 });
      const rows = yield* sql`
      SELECT subagent_id, payload_json, completion_delivery_state
      FROM orchestration_v2_projection_subagents ORDER BY subagent_id`;
      assert.deepEqual(rows, [
        ...(damaged
          ? [
              {
                subagent_id: "subagent:damaged",
                payload_json: "{",
                completion_delivery_state: null,
              },
            ]
          : []),
        {
          subagent_id: "subagent:no-delivery",
          payload_json: "{}",
          completion_delivery_state: null,
        },
        {
          subagent_id: "subagent:readable",
          payload_json: payload,
          completion_delivery_state: "pending",
        },
      ]);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
