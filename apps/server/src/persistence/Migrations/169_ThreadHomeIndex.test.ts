import { assert, it } from "@effect/vitest";
import { ProfileId } from "@weave/contracts";
import * as NodeSqliteClient from "@weave/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { threadsElsewhereQuery, threadsNotListedQuery } from "../../profiles/homes.ts";
import { runMigrations } from "../Migrations.ts";
import ThreadHomeIndex from "./169_ThreadHomeIndex.ts";

it.layer(NodeSqliteClient.layer({ filename: ":memory:" }))("169_ThreadHomeIndex", (it) => {
  it.effect("answers whose a thread is without opening it, from before and after", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const insert = (id: string, payload: string) =>
        sql`INSERT INTO orchestration_v2_projection_threads (
            thread_id, project_id, title, default_provider, provider_instance_id, runtime_mode,
            interaction_mode, created_at, updated_at, payload_json
          ) VALUES (${id}, 'project', '', 'codex', 'codex', '', '', '', '', ${payload})`;
      const personal = ProfileId.make("personal");
      yield* runMigrations({ toMigrationInclusive: 168 });
      yield* sql`INSERT INTO profiles VALUES ('work', 'Work', 'home', 'indigo', 0, 1, '', ''),
        ('personal', 'Personal', 'home', 'indigo', 1, 0, '', '')`;
      yield* insert("mine", '{"homeProfileId":"personal"}');
      yield* insert("plain", "{}");
      yield* insert("unreadable", "{");
      yield* insert("odd", '{"shownInProfileIds":"personal"}');
      yield* runMigrations({ toMigrationInclusive: 169 });
      yield* insert("visitor", '{"shownInProfileIds":["personal"]}');
      yield* insert("moved", "{}");
      yield* sql`UPDATE orchestration_v2_projection_threads
        SET payload_json = '{"homeProfileId":"personal"}' WHERE thread_id = 'moved'`;
      yield* ThreadHomeIndex;

      const reads = {
        "agent of the first": threadsElsewhereQuery(sql, undefined),
        "agent of the second": threadsElsewhereQuery(sql, personal),
        "search in the first": threadsNotListedQuery(sql, undefined, ProfileId.make("work")),
        "search in the second": threadsNotListedQuery(sql, personal, personal),
      };
      const found: Record<string, ReadonlyArray<string>> = {};
      for (const [name, query] of Object.entries(reads)) {
        found[name] = (yield* query).map((row) => row.thread_id).toSorted();
        const plan = yield* sql<{ readonly detail: string }>`EXPLAIN QUERY PLAN ${query}`;
        assert.isTrue(
          plan.some(({ detail }) =>
            detail.includes("USING COVERING INDEX orchestration_v2_projection_threads_home_idx"),
          ),
          `${name}: ${plan.map(({ detail }) => detail).join(", ")}`,
        );
      }
      assert.deepEqual(found, {
        "agent of the first": ["mine", "moved"],
        "agent of the second": ["odd", "plain", "unreadable", "visitor"],
        "search in the first": ["mine", "moved"],
        "search in the second": ["plain", "unreadable"],
      });
    }),
  );
});
