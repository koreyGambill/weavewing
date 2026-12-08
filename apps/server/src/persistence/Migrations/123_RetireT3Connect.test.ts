import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@weave/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../Migrations.ts";

it.effect("drops Connect tables, revokes Connect credentials and strips guest links", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations({ toMigrationInclusive: 122 });
    yield* sql`
      INSERT INTO auth_pairing_links
        (id, credential, method, scopes, subject, created_at, expires_at, requires_connect_approval)
      VALUES
        ('lan', 'c1', 'one-time-token', '[]', 'one-time-token', '2026-11-01', '2026-12-01', 0),
        ('pending', 'c2', 'one-time-token', '[]', 'one-time-token', '2026-11-01', '2026-12-01', 1),
        ('cloud', 'c3', 'one-time-token', '[]', 'cloud-connect', '2026-11-01', '2026-12-01', 0)
    `;
    yield* sql`
      INSERT INTO auth_sessions (session_id, subject, scopes, method, issued_at, expires_at)
      VALUES
        ('phone', 'one-time-token', '[]', 'bearer-session-token', '2026-11-01', '2026-12-01'),
        ('relay', 'cloud-connect', '[]', 'bearer-session-token', '2026-11-01', '2026-12-01')
    `;
    yield* sql`
      INSERT INTO orchestration_v2_projection_threads (
        thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
        created_at, updated_at, payload_json
      )
      VALUES
        ('shared', 'p', 'Shared', 'codex', 'full-access', 'default', '2026-11-01', '2026-11-01',
          '{"title":"Shared","guestShare":{"id":"g"}}'),
        ('plain', 'p', 'Plain', 'codex', 'full-access', 'default', '2026-11-01', '2026-11-01',
          '{"title":"Plain"}')
    `;

    assert.deepStrictEqual(yield* runMigrations({ toMigrationInclusive: 123 }), [
      [123, "RetireT3Connect"],
    ]);

    const tables = yield* sql<{ readonly name: string }>`
      SELECT name FROM sqlite_master
      WHERE type = 'table'
        AND name IN ('auth_connect_devices', 'scheduled_task_webhook_relay_deliveries')
    `;
    assert.lengthOf(tables, 0);
    const links = yield* sql<{ readonly id: string; readonly revoked: number }>`
      SELECT id, revoked_at IS NOT NULL AS revoked FROM auth_pairing_links ORDER BY id
    `;
    assert.deepStrictEqual(
      links.map((row) => [row.id, row.revoked]),
      [
        ["cloud", 1],
        ["lan", 0],
        ["pending", 1],
      ],
    );
    const sessions = yield* sql<{ readonly session_id: string; readonly revoked: number }>`
      SELECT session_id, revoked_at IS NOT NULL AS revoked FROM auth_sessions ORDER BY session_id
    `;
    assert.deepStrictEqual(
      sessions.map((row) => [row.session_id, row.revoked]),
      [
        ["phone", 0],
        ["relay", 1],
      ],
    );
    assert.deepStrictEqual(
      yield* sql`SELECT payload_json FROM orchestration_v2_projection_threads ORDER BY thread_id`,
      [{ payload_json: '{"title":"Plain"}' }, { payload_json: '{"title":"Shared"}' }],
    );
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
