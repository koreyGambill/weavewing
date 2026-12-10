import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@weave/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { runMigrations } from "../Migrations.ts";

it.layer(NodeSqliteClient.layer({ filename: ":memory:" }))("126_Channels", (it) => {
  it.effect("assigns existing alerts stable cursors while preserving their workflow state", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 123 });
      const at = "2026-01-01T00:00:00.000Z";
      const verification = '{"status":"pending"}';
      yield* sql`INSERT INTO notifications (
        id, created_at, updated_at, severity, title, source_json, thread_id,
        read_at, dismissed_at, snoozed_until, verification_json, dedupe_key, repeat_count
      ) VALUES (
        'existing', ${at}, ${at}, 'critical', 'Test alert', '{"kind":"agent","threadId":"thread"}',
        'thread', ${at}, ${at}, ${at}, ${verification}, 'dedupe', 3
      )`;
      yield* runMigrations();
      assert.deepStrictEqual(
        yield* sql`SELECT posts_per_hour, guidance FROM channels WHERE slug = 'alerts'`,
        [{ posts_per_hour: 20, guidance: null }],
      );
      assert.isEmpty(yield* runMigrations());
      assert.deepStrictEqual(
        yield* sql`SELECT channels.slug, channel_sequence, thread_id, read_at, dismissed_at,
          snoozed_until, verification_json, dedupe_key, repeat_count
          FROM notifications JOIN channels ON channels.id = notifications.channel_id`,
        [
          {
            slug: "alerts",
            channel_sequence: 1,
            thread_id: "thread",
            read_at: at,
            dismissed_at: at,
            snoozed_until: at,
            verification_json: verification,
            dedupe_key: "dedupe",
            repeat_count: 3,
          },
        ],
      );
      yield* sql`INSERT INTO notifications (id, created_at, updated_at, severity, title, source_json, dedupe_key)
        VALUES ('next', ${at}, ${at}, 'warning', 'Next alert', '{}', 'next')`;
      assert.deepStrictEqual(
        yield* sql`SELECT channel_sequence FROM notifications WHERE id = 'next'`,
        [{ channel_sequence: 2 }],
      );
      const plan = yield* sql<{
        detail: string;
      }>`EXPLAIN QUERY PLAN SELECT 1 FROM notifications INDEXED BY idx_notifications_channel_unacknowledged
        WHERE channel_id = 'fixture' AND read_at IS NULL AND dismissed_at IS NULL LIMIT 1 OFFSET 999`;
      assert.isTrue(
        plan.some(({ detail }) => detail.includes("idx_notifications_channel_unacknowledged")),
      );
      yield* sql`INSERT INTO channels (id, slug, name) VALUES ('fixture', 'fixture', 'Fixture')`;
      yield* sql`INSERT INTO notifications (id, created_at, updated_at, severity, title, source_json, dedupe_key, channel_id)
        VALUES ('feed-post', ${at}, ${at}, 'info', 'Fixture', '{}', 'fixture', 'fixture')`;
      yield* sql`DELETE FROM channels WHERE id = 'fixture'`;
      assert.deepStrictEqual(yield* sql`SELECT id FROM notifications ORDER BY id`, [
        { id: "existing" },
        { id: "next" },
      ]);
    }),
  );
});
