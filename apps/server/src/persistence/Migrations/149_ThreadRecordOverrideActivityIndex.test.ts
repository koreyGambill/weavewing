import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@weave/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { runMigrations } from "../Migrations.ts";

it.layer(NodeSqliteClient.layer({ filename: ":memory:" }))(
  "149_ThreadRecordOverrideActivityIndex",
  (it) => {
    it.effect("indexes only existing override revisions and keeps every row as it was", () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* runMigrations({ toMigrationInclusive: 148 });
        const payloads = [
          { id: "plain", text: "Ordinary revision" },
          { id: "applied", overrideChange: { action: "applied", reason: "Why" } },
          {
            id: "ended",
            overrideChange: { action: "ended", reason: "Done", actorThreadId: "lead" },
          },
          { id: "null-change", overrideChange: null },
        ];
        for (const [index, payload] of payloads.entries()) {
          yield* sql`
            INSERT INTO thread_record_revisions
              (thread_id, entry_id, position, is_current, retired, recorded_at_ms, payload_json)
            VALUES ('thread', ${payload.id}, ${index + 1}, 1, 0, 0, ${JSON.stringify(payload)})
          `;
        }
        const before = yield* sql`SELECT * FROM thread_record_revisions ORDER BY sequence`;

        yield* runMigrations();
        yield* sql`
          INSERT INTO thread_record_revisions
            (thread_id, entry_id, position, is_current, retired, recorded_at_ms, payload_json)
          VALUES ('thread', 'later', 5, 1, 0, 0, '{"id":"later","overrideChange":{"action":"updated","reason":"Later"}}')
        `;

        assert.deepStrictEqual(
          yield* sql`SELECT * FROM thread_record_revisions WHERE entry_id <> 'later' ORDER BY sequence`,
          before,
        );
        const indexed = yield* sql<{ entry_id: string }>`
          SELECT entry_id FROM thread_record_revisions
            INDEXED BY thread_record_override_activity_idx
          WHERE json_extract(payload_json, '$.overrideChange.action') IS NOT NULL
          ORDER BY sequence DESC
        `;
        assert.deepStrictEqual(
          indexed.map(({ entry_id }) => entry_id),
          ["later", "ended", "applied"],
        );
      }),
    );
  },
);
