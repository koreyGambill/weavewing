import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@weave/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { runMigrations } from "../Migrations.ts";
import SlashMessageIndex from "./157_SlashMessageIndex.ts";

it.layer(NodeSqliteClient.layer({ filename: ":memory:" }))("157_SlashMessageIndex", (it) => {
  it.effect("holds the user's messages that start with a slash, from before and after", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const insert = (id: string, payload: string, role = "user") =>
        sql`INSERT INTO orchestration_v2_projection_messages (
            message_id, thread_id, role, streaming, created_at, updated_at, payload_json
          ) VALUES (${id}, 'thread', ${role}, 0, ${id}, '', ${payload})`;
      const text = (value: string) => `{"text":${JSON.stringify(value)}}`;
      // The size of a partial index is the number of rows it covers.
      const indexed = Effect.gen(function* () {
        yield* sql`ANALYZE orchestration_v2_projection_messages`;
        const [row] = yield* sql<{ readonly stat: string }>`SELECT stat FROM sqlite_stat1
          WHERE idx = 'orchestration_v2_projection_messages_slash_idx'`;
        return Number(row?.stat.split(" ")[0] ?? 0);
      });
      yield* runMigrations({ toMigrationInclusive: 156 });
      yield* insert("1", text("/compact"));
      yield* insert("2", text(" \u3000\n/goal ship it"));
      yield* insert("3", text("Go on"));
      yield* insert("4", text("/compact"), "assistant");
      yield* insert("5", "{}");
      yield* runMigrations({ toMigrationInclusive: 157 });
      assert.strictEqual(yield* indexed, 2);

      yield* insert("6", text("/review"));
      yield* sql`UPDATE orchestration_v2_projection_messages SET payload_json = ${text("Go on")}
        WHERE message_id = '1'`;
      yield* sql`DELETE FROM orchestration_v2_projection_messages WHERE message_id = '2'`;
      assert.strictEqual(yield* indexed, 1);
      yield* SlashMessageIndex;
      assert.strictEqual(yield* indexed, 1);
    }),
  );
});
