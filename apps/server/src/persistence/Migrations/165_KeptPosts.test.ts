import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@weave/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { runMigrations } from "../Migrations.ts";

it.layer(NodeSqliteClient.layer({ filename: ":memory:" }))("165_KeptPosts", (it) => {
  it.effect("leaves the posts and automations of a server at 163 as they were", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 163 });
      yield* sql`INSERT INTO notifications (id, created_at, updated_at, severity, title, source_json,
        dedupe_key, page_json) VALUES ('post', '2026-01-01', '2026-01-02', 'info', 'Builds', '{}',
        'key', '{"attachmentId":"page"}')`;
      const columns = yield* sql<{ name: string }>`SELECT name FROM
        pragma_table_info('scheduled_tasks') WHERE "notnull" = 1 AND dflt_value IS NULL`;
      yield* sql`INSERT INTO scheduled_tasks ${sql.insert(
        Object.fromEntries(columns.map(({ name }) => [name, `the ${name}`])),
      )}`;
      const posts = yield* sql`SELECT * FROM notifications`;
      const automations = yield* sql`SELECT * FROM scheduled_tasks`;
      yield* runMigrations({ toMigrationInclusive: 165 });
      const notKept = { kept_by: null, kept_at: null, kept_failed_at: null, kept_problem: null };
      assert.deepEqual(
        yield* sql`SELECT * FROM notifications`,
        posts.map((post) => ({ ...post, ...notKept })),
      );
      assert.lengthOf(automations, 1);
      assert.deepEqual(yield* sql`SELECT * FROM scheduled_tasks`, automations);
    }),
  );
});
