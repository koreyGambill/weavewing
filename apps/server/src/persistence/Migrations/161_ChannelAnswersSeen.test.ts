import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@weave/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { runMigrations } from "../Migrations.ts";

it.layer(NodeSqliteClient.layer({ filename: ":memory:" }))("161_ChannelAnswersSeen", (it) => {
  it.effect("starts with every answer that is already there as seen", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 160 });
      for (const id of ["answered", "quiet"]) {
        yield* sql`INSERT INTO notifications (id, created_at, updated_at, severity, title, source_json, dedupe_key)
          VALUES (${id}, '2026-01-01', '2026-01-01', 'info', ${id}, '{}', ${id})`;
      }
      for (const body of ["one", "two"]) {
        yield* sql`INSERT INTO channel_replies (notification_id, source_json, body, created_at)
          VALUES ('answered', '{}', ${body}, '2026-01-01')`;
      }
      yield* runMigrations({ toMigrationInclusive: 161 });
      assert.deepEqual(
        yield* sql`SELECT id, answers_seen_through AS seen FROM notifications ORDER BY id`,
        [
          { id: "answered", seen: 2 },
          { id: "quiet", seen: 0 },
        ],
      );
    }),
  );
});
