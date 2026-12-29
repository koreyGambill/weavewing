import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@weave/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { runMigrations } from "../Migrations.ts";
import LinkMentionsByThreadTime from "./159_LinkMentionsByThreadTime.ts";

it.layer(NodeSqliteClient.layer({ filename: ":memory:" }))("159_LinkMentionsByThreadTime", (it) => {
  it.effect("lists mentions from before and after it by thread and time, and keeps them all", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const insert = (message: string, thread: string, at: string) =>
        sql`INSERT INTO link_mentions (
            message_id, thread_id, role, ordinal, kind, target, link_key, occurred_at
          ) VALUES (${message}, ${thread}, 'assistant', 0, 'web', 'a', 'url:a', ${at})`;
      const indexed = sql<{ readonly id: string }>`
        SELECT message_id AS id FROM link_mentions INDEXED BY link_mentions_thread_time_idx
        WHERE thread_id = 'one' ORDER BY occurred_at, mention_id`.pipe(
        Effect.map((rows) => rows.map(({ id }) => id)),
      );
      yield* runMigrations({ toMigrationInclusive: 158 });
      yield* insert("later", "one", "2026-01-02");
      yield* insert("other", "two", "2026-01-01");
      yield* insert("first", "one", "2026-01-01");
      yield* runMigrations({ toMigrationInclusive: 159 });
      yield* insert("last", "one", "2026-01-03");
      yield* LinkMentionsByThreadTime;
      assert.deepEqual(yield* indexed, ["first", "later", "last"]);
    }),
  );
});
