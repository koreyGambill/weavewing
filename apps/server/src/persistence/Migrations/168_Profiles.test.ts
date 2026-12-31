import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@weave/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { runMigrations } from "../Migrations.ts";
import Profiles from "./168_Profiles.ts";

it.layer(NodeSqliteClient.layer({ filename: ":memory:" }))("168_Profiles", (it) => {
  it.effect("starts without profiles, allows one first, and can run again", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 168 });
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

// 166 and 167 come from other work, so a database can stand before or after them.
for (const before of [165, 167])
  it.layer(NodeSqliteClient.layer({ filename: ":memory:" }))(
    `168_Profiles after ${before}`,
    (it) => {
      it.effect("keeps a listening thread's count and permission", () =>
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* runMigrations({ toMigrationInclusive: before });
          yield* sql`INSERT INTO channels (id, slug, name, listener_messages,
          listener_thread_messages, listener_outside_thread_id)
        VALUES ('reports', 'reports', 'Reports', 4, 7, 'desk'), ('quiet', 'quiet', 'Quiet', 0, 0, NULL)`;
          yield* sql`INSERT INTO scheduled_tasks ${sql.insert({
            task_id: "listens",
            title: "Listens to Reports",
            prompt: "",
            enabled: 1,
            project_id: "project",
            thread_id: "desk",
            schedule_json: '{"type":"event","channelId":"reports","listen":"every"}',
            workspace_strategy_json: "{}",
            model_selection_json: "{}",
            runtime_mode: "full-access",
            interaction_mode: "default",
            created_by: "user",
            creation_source: "web",
            last_run_status: "never",
            run_count: 0,
            created_at: "2026-01-01",
            updated_at: "2026-01-01",
          })}`;
          yield* runMigrations({ toMigrationInclusive: 168 });
          const kept = [
            {
              channel_id: "reports",
              thread_id: "desk",
              messages: 4,
              thread_messages: 7,
              hears_outside: 1,
            },
          ];
          assert.deepEqual(yield* sql`SELECT * FROM channel_listeners`, kept);
          yield* Profiles;
          assert.deepEqual(yield* sql`SELECT * FROM channel_listeners`, kept);
          const ran = yield* sql<{ id: number }>`
        SELECT migration_id AS id FROM effect_sql_migrations ORDER BY rowid`;
          const order = ran.map(({ id }) => id);
          assert.deepEqual(
            order,
            order.toSorted((left, right) => left - right),
          );
          assert.equal(order.at(-1), 168);
        }),
      );
    },
  );
