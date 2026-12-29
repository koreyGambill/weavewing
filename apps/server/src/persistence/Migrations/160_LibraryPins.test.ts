import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@weave/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { runMigrations } from "../Migrations.ts";
import LibraryPins from "./160_LibraryPins.ts";

it.layer(NodeSqliteClient.layer({ filename: ":memory:" }))("160_LibraryPins", (it) => {
  it.effect("keeps a thing once in each place, and its pins when it runs again", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 160 });
      const insert = (id: string, place: string) =>
        sql`INSERT INTO library_pins ${sql.insert({
          pin_id: id,
          pinned_in: place,
          pinned_at: "2026-01-01",
          item_key: "ticket:OR-1",
          kind: "ticket",
          title: "OR-1",
          item_at: "2026-01-01",
          thread_id: "one",
        })}`;
      yield* insert("here", "one");
      yield* insert("everywhere", "");
      assert.isTrue((yield* Effect.exit(insert("again", "one")))._tag === "Failure");
      yield* LibraryPins;
      const kept = yield* sql<{ readonly id: string }>`
        SELECT pin_id AS id FROM library_pins ORDER BY pin_id`;
      assert.deepEqual(
        kept.map(({ id }) => id),
        ["everywhere", "here"],
      );
    }),
  );
});
