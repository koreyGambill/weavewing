import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@weave/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { runMigrations } from "../Migrations.ts";

it.layer(NodeSqliteClient.layer({ filename: ":memory:" }))("134_ChannelSubscriptions", (it) => {
  it.effect("adds subscription and event columns and the standard channel table, no index", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 133 });
      const indexes = () =>
        sql<{ name: string }>`SELECT name FROM sqlite_master
          WHERE type = 'index' AND tbl_name = 'notifications' ORDER BY name`;
      const before = (yield* indexes()).map((row) => row.name);
      yield* runMigrations({ toMigrationInclusive: 134 });
      assert.deepStrictEqual(
        (yield* indexes()).map((row) => row.name),
        before,
      );
      const columns = (table: string) =>
        sql<{ name: string }>`SELECT name FROM pragma_table_info(${table})`.pipe(
          Effect.map((rows) => rows.map((row) => row.name)),
        );
      assert.include(yield* columns("channels"), "subscriptions_json");
      assert.include(yield* columns("notifications"), "event_json");
      assert.deepStrictEqual(yield* columns("standard_channels"), ["slug", "created_at"]);
    }),
  );
});
