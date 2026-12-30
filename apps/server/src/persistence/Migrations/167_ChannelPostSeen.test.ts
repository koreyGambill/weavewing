import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@weave/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { runMigrations } from "../Migrations.ts";

const CHANNEL = "00000000-0000-4000-8000-000000000099";

it.layer(NodeSqliteClient.layer({ filename: ":memory:" }))("167_ChannelPostSeen", (it) => {
  it.effect(
    "copies saved posts once, also after it was interrupted, and leaves the rest alone",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* runMigrations({ toMigrationInclusive: 165 });
        yield* sql`INSERT INTO channels (id, slug, name) VALUES (${CHANNEL}, 'deploys', 'Deploys')`;
        yield* sql`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1500)
        INSERT INTO notifications (id, created_at, updated_at, severity, title, source_json, dedupe_key, channel_id, flagged)
        SELECT 'n' || i, '2026-01-01', '2026-01-01', 'info', 'Post ' || i, '{}', 'n' || i, ${CHANNEL}, i <= 1200
        FROM n`;
        yield* sql`UPDATE channels SET read_through = 700 WHERE id = ${CHANNEL}`;
        const flagged = yield* sql`SELECT id FROM notifications WHERE flagged = 1`;
        assert.lengthOf(flagged, 1200);

        // Something in the way of the last statement undoes all of it.
        yield* sql`CREATE TRIGGER in_the_way BEFORE INSERT ON message_bookmarks
        WHEN NEW.message_id LIKE '%:600' BEGIN SELECT RAISE(ABORT, 'interrupted'); END`;
        assert.strictEqual((yield* Effect.exit(runMigrations()))._tag, "Failure");
        assert.lengthOf(yield* sql`SELECT 1 FROM message_bookmarks`, 0);
        assert.lengthOf(
          yield* sql`SELECT 1 FROM pragma_table_info('notifications') WHERE name = 'seen'`,
          0,
        );
        yield* sql`DROP TRIGGER in_the_way`;
        yield* runMigrations();
        yield* runMigrations();

        const marks = yield* sql<{
          thread: string;
          message: string;
          todo: number;
          excerpt: string;
        }>`
        SELECT thread_id AS thread, message_id AS message, todo, excerpt FROM message_bookmarks
        ORDER BY rowid`;
        assert.lengthOf(marks, 1200);
        assert.deepStrictEqual(marks[599], {
          thread: `channel:${CHANNEL}`,
          message: `channel-post:${CHANNEL}:600`,
          todo: 0,
          excerpt: "Post 600",
        });
        assert.lengthOf(
          yield* sql`SELECT 1 FROM sqlite_master WHERE type = 'trigger' AND name LIKE '%flagged%'`,
          4,
        );
        assert.lengthOf(yield* sql`SELECT 1 FROM notifications WHERE kept_by GLOB 'mark:*'`, 1200);
        // An older build reads the same as before.
        assert.lengthOf(yield* sql`SELECT 1 FROM notifications WHERE flagged = 1`, 1200);
        assert.deepStrictEqual(
          yield* sql`SELECT read_through AS position FROM channels WHERE id = ${CHANNEL}`,
          [{ position: 700 }],
        );
      }),
  );

  it.effect("tells clients to load posts again for a change, but not for reading one", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const revision = sql<{ at: number }>`SELECT posts_revision AS at FROM channels
        WHERE id = ${CHANNEL}`.pipe(Effect.map(([row]) => row!.at));
      const before = yield* revision;
      yield* sql`UPDATE notifications SET seen = 1 WHERE id = 'n800'`;
      assert.strictEqual(yield* revision, before);
      yield* sql`UPDATE notifications SET flagged = 0 WHERE id = 'n800'`;
      assert.strictEqual(yield* revision, before + 1);
    }),
  );

  it.effect("marks for older builds what no limit may delete, beside an automation's own", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const post = (id: string) =>
        sql<{ by: string | null; at: string | null; saved: number }>`
          SELECT kept_by AS "by", kept_at AS at, flagged AS saved FROM notifications WHERE id = ${id}`.pipe(
          Effect.map(([row]) => [row!.by, row!.at, row!.saved]),
        );
      const mark = (id: number, todo: 0 | 1) => sql`INSERT INTO message_bookmarks
        (bookmark_id, thread_id, message_id, passage_key, role, excerpt, todo, flagged_at)
        VALUES (${`b${id}`}, ${`channel:${CHANNEL}`}, ${`channel-post:${CHANNEL}:${id}`}, '',
          'assistant', '', ${todo}, '2026-01-01')`;
      yield* mark(1300, 1);
      assert.deepStrictEqual(yield* post("n1300"), ["mark:n1300", null, 0]);
      yield* sql`UPDATE message_bookmarks SET done_at = '2026-01-02' WHERE bookmark_id = 'b1300'`;
      assert.deepStrictEqual(yield* post("n1300"), [null, null, 0]);
      yield* sql`UPDATE message_bookmarks SET done_at = NULL WHERE bookmark_id = 'b1300'`;
      assert.deepStrictEqual(yield* post("n1300"), ["mark:n1300", null, 0]);
      yield* sql`DELETE FROM message_bookmarks WHERE bookmark_id = 'b1300'`;
      assert.deepStrictEqual(yield* post("n1300"), [null, null, 0]);
      // What an older build saves is safe from it, too.
      yield* sql`UPDATE notifications SET flagged = 1 WHERE id = 'n1301'`;
      assert.deepStrictEqual(yield* post("n1301"), ["mark:n1301", null, 1]);

      yield* sql`UPDATE notifications SET kept_by = 'task', kept_at = '2026-01-01' WHERE id = 'n1302'`;
      yield* mark(1302, 0);
      assert.deepStrictEqual(yield* post("n1302"), ["task", "2026-01-01", 1]);
      yield* sql`UPDATE notifications SET kept_by = NULL WHERE id = 'n1302'`;
      assert.deepStrictEqual(yield* post("n1302"), ["mark:n1302", null, 1]);
    }),
  );
});
