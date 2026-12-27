import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@weave/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { runMigrations } from "../Migrations.ts";
import UnsettledThreadIndex from "./158_UnsettledThreadIndex.ts";

it.layer(NodeSqliteClient.layer({ filename: ":memory:" }))("158_UnsettledThreadIndex", (it) => {
  it.effect("holds the threads nobody settled, archived or deleted, from before and after", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const insert = (id: string, payload: string, deletedAt: string | null = null) =>
        sql`INSERT INTO orchestration_v2_projection_threads (
            thread_id, project_id, title, default_provider, provider_instance_id, runtime_mode,
            interaction_mode, created_at, updated_at, deleted_at, payload_json
          ) VALUES (${id}, 'project', '', 'codex', 'codex', '', '', '', '', ${deletedAt}, ${payload})`;
      const indexed = sql<{ readonly id: string }>`
        SELECT thread_id AS id FROM orchestration_v2_projection_threads
          INDEXED BY orchestration_v2_projection_threads_unsettled_idx
        WHERE deleted_at IS NULL AND CASE WHEN json_valid(payload_json)
          THEN json_extract(payload_json, '$.archivedAt') IS NULL
            AND json_extract(payload_json, '$.settledOverride') IS NULL
          ELSE 1 END
        ORDER BY thread_id`.pipe(Effect.map((rows) => rows.map((row) => row.id)));
      const open = '{"archivedAt":null,"settledOverride":null}';
      const settled = '{"archivedAt":null,"settledOverride":"settled"}';
      yield* runMigrations({ toMigrationInclusive: 157 });
      yield* insert("archived", '{"archivedAt":"2026-01-01","settledOverride":null}');
      yield* insert("deleted", open, "2026-01-01");
      yield* insert("kept", '{"archivedAt":null,"settledOverride":"active"}');
      yield* insert("open", open);
      yield* insert("settled", settled);
      yield* insert("unreadable", "{");
      yield* runMigrations({ toMigrationInclusive: 158 });
      assert.deepEqual(yield* indexed, ["open", "unreadable"]);

      yield* insert("later", open);
      yield* sql`UPDATE orchestration_v2_projection_threads SET payload_json = ${settled}
        WHERE thread_id = 'open'`;
      yield* sql`UPDATE orchestration_v2_projection_threads SET payload_json = ${open}
        WHERE thread_id = 'settled'`;
      yield* UnsettledThreadIndex;
      assert.deepEqual(yield* indexed, ["later", "settled", "unreadable"]);
    }),
  );
});
