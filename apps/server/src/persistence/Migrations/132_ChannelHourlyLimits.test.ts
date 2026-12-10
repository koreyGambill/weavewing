import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@weave/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { runMigrations } from "../Migrations.ts";

it.layer(NodeSqliteClient.layer({ filename: ":memory:" }))("132_ChannelHourlyLimits", (it) => {
  it.effect("moves old per-sender defaults to per-channel ones and keeps chosen limits", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 131 });
      yield* sql`INSERT INTO channels (id, slug, name, posts_per_hour) VALUES
        ('default', 'default', 'Default', 60), ('chosen', 'chosen', 'Chosen', 7)`;
      yield* runMigrations();
      assert.deepStrictEqual(yield* sql`SELECT slug, posts_per_hour FROM channels ORDER BY slug`, [
        { slug: "alerts", posts_per_hour: 20 },
        { slug: "chosen", posts_per_hour: 7 },
        { slug: "default", posts_per_hour: 100 },
      ]);
    }),
  );
});

it.layer(NodeSqliteClient.layer({ filename: ":memory:" }))("132_ChannelHourlyLimits", (it) => {
  it.effect("keeps a chosen Alerts limit", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 131 });
      yield* sql`UPDATE channels SET posts_per_hour = 15 WHERE slug = 'alerts'`;
      yield* runMigrations();
      assert.deepStrictEqual(
        yield* sql`SELECT posts_per_hour FROM channels WHERE slug = 'alerts'`,
        [{ posts_per_hour: 15 }],
      );
    }),
  );
});
