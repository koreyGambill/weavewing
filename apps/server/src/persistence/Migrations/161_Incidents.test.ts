import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@weave/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { runMigrations } from "../Migrations.ts";

it.layer(NodeSqliteClient.layer({ filename: ":memory:" }))("161_Incidents", (it) => {
  it.effect(
    "keeps urgent alerts that still wait at the top, and leaves every other row as it is",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* runMigrations({ toMigrationInclusive: 160 });
        yield* sql`INSERT INTO channels (id, slug, name) VALUES ('feed', 'builds', 'Builds')`;
        const alert = (
          id: string,
          columns: { severity?: string; key?: string; readAt?: string; verification?: string },
        ) =>
          sql`INSERT INTO notifications (
            id, created_at, updated_at, severity, title, body, source_json, dedupe_key, read_at,
            verification_json
          ) VALUES (${id}, '2026-01-01', '2026-01-02', ${columns.severity ?? "critical"}, ${id},
            ' What happened ', '{}', ${columns.key ?? id}, ${columns.readAt ?? null},
            ${columns.verification ?? null})`;
        yield* alert("waits", {});
        yield* alert("important", { severity: "warning" });
        yield* alert("read", { readAt: "2026-01-03" });
        yield* alert("unchecked", { verification: '{"status":"pending"}' });
        // The same key twice can hold only one open incident.
        yield* alert("waits-again", { key: "waits" });
        // One sender starts with ten, however many keys it used, and the newest of them.
        for (let index = 10; index < 23; index++)
          yield* sql`INSERT INTO notifications (
            id, created_at, updated_at, severity, title, source_json, dedupe_key
          ) VALUES (${`many-${index}`}, '2026-01-01', ${`2026-01-${index}`}, 'critical',
            ${`many-${index}`}, '{}', ${`mcp:many\nkey ${index}`})`;
        const before = yield* sql`SELECT * FROM notifications ORDER BY id`;
        yield* runMigrations({ toMigrationInclusive: 161 });

        const open = yield* sql<{
          title: string;
          summary: string;
          opened_at: string;
          loud_at: string;
        }>`
        SELECT title, summary, opened_at, loud_at FROM incidents
          WHERE title NOT LIKE 'many-%'`;
        const many = yield* sql<{ title: string }>`SELECT title FROM incidents
          WHERE title LIKE 'many-%' ORDER BY title`;
        assert.deepEqual(
          many.map(({ title }) => title),
          Array.from({ length: 10 }, (_, index) => `many-${index + 13}`),
        );
        assert.lengthOf(open, 1);
        assert.match(open[0]!.title, /^waits/);
        assert.deepInclude(open[0], {
          summary: "What happened",
          opened_at: "2026-01-01",
          loud_at: "2026-01-02",
        });
        assert.deepEqual(
          yield* sql`SELECT * FROM notifications ORDER BY id`,
          before.map((row) => ({ ...row, need: null })),
        );

        yield* sql`INSERT INTO incidents (id, channel_id, channel_sequence, incident_key, title,
        summary, said_by_json, opened_at, updated_at, loud_at)
        VALUES ('i', 'feed', 1, 'k', 't', '', '{}', '', '', '')`;
        yield* sql`DELETE FROM channels WHERE id = 'feed'`;
        assert.lengthOf(yield* sql`SELECT 1 FROM incidents WHERE channel_id = 'feed'`, 0);
      }),
  );
});
