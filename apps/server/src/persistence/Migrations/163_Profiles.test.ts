import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@weave/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { runMigrations } from "../Migrations.ts";
import Profiles from "./163_Profiles.ts";

it.layer(NodeSqliteClient.layer({ filename: ":memory:" }))("163_Profiles", (it) => {
  it.effect("starts without profiles, allows one first, and can run again", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 163 });
      assert.deepEqual(yield* sql`SELECT * FROM profiles`, []);
      const insert = (id: string) =>
        sql`INSERT INTO profiles ${sql.insert({
          profile_id: id,
          name: id,
          symbol: "briefcase",
          color: "blue",
          sort_order: 0,
          is_first: 1,
          created_at: "2026-01-01",
          updated_at: "2026-01-01",
        })}`;
      yield* insert("one");
      assert.isTrue((yield* Effect.exit(insert("two")))._tag === "Failure");
      yield* Profiles;
      assert.lengthOf(yield* sql`SELECT profile_id FROM profiles`, 1);
    }),
  );
});
