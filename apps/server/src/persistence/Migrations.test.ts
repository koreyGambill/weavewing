// @effect-diagnostics nodeBuiltinImport:off - copies a database the way the local update does.
import * as NodeSqlite from "node:sqlite";

import { assert, describe, it } from "@effect/vitest";
import * as NodeSqliteClient from "@weave/shared/nodeSqliteClient";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import { migrationClassifications, migrationManifest, runMigrations } from "./Migrations.ts";
import * as SqlitePersistence from "./Sqlite.ts";

const v2Migrations = migrationManifest.filter(([id]) => id >= 55);
const newerMigrationId = Math.max(...migrationManifest.map(([id]) => id)) + 1;

const history = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly migration_id: number; readonly name: string }>`
    SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id
  `;
  return rows.map((row) => [row.migration_id, row.name] as const);
});

const v2TableCount = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'orchestration_v2_%'
  `;
  return rows.length;
});

describe("runMigrations", () => {
  it.effect("retains unreadable thread, automation and decision rows during later backfills", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const at = "2026-01-01T00:00:00.000Z";
      yield* runMigrations({ toMigrationInclusive: 120 });
      yield* sql`
        INSERT INTO orchestration_v2_projection_threads (thread_id, project_id, title, default_provider,
          runtime_mode, interaction_mode, created_at, updated_at, payload_json)
        VALUES ('thread:damaged', 'project:example', 'Acme', 'codex', 'full-access', 'default', ${at}, ${at}, '{')
      `;
      yield* sql`
        INSERT INTO scheduled_tasks (task_id, title, prompt, enabled, schedule_json, project_id,
          thread_id, workspace_strategy_json, model_selection_json, runtime_mode, interaction_mode,
          created_by, creation_source, created_at, updated_at, next_run_at, last_run_status, run_count, thread_mode)
        VALUES ('task:damaged', 'Acme', 'Continue', 1, '{', 'project:example', 'thread:damaged',
          '{}', '{}', 'full-access', 'default', 'agent', 'server', ${at}, ${at}, ${at}, 'never', 0, 'continue')
      `;
      yield* sql`
        INSERT INTO notifications (id, created_at, updated_at, severity, title, source_json, dedupe_key)
        VALUES ('notification:damaged', ${at}, ${at}, 'info', 'Acme', '{', 'acme')
      `;
      yield* runMigrations({ toMigrationInclusive: 140 });
      yield* sql`
        INSERT INTO decisions (number, source_thread_id, state, scope_kind, payload_json)
        VALUES (1, 'thread:damaged', 'confirmed', 'thread', '{'),
               (2, 'thread:damaged', 'confirmed', 'thread', '{"replaces":"D-1"}')
      `;
      yield* runMigrations();
      assert.deepStrictEqual(
        yield* sql`SELECT payload_json FROM orchestration_v2_projection_threads`,
        [{ payload_json: "{" }],
      );
      assert.deepStrictEqual(yield* sql`SELECT schedule_json, wake FROM scheduled_tasks`, [
        { schedule_json: "{", wake: 0 },
      ]);
      assert.deepStrictEqual(yield* sql`SELECT source_json FROM notifications`, [
        { source_json: "{" },
      ]);
      assert.deepStrictEqual(
        yield* sql`SELECT payload_json, state FROM decisions WHERE number = 1`,
        [{ payload_json: "{", state: "confirmed" }],
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("keeps unreadable legacy events, activities and projects through upgrade", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const at = "2026-01-01T00:00:00.000Z";
      yield* runMigrations({ toMigrationInclusive: 10 });
      yield* sql`
        INSERT INTO orchestration_events (
          event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at,
          command_id, actor_kind, payload_json, metadata_json
        ) VALUES
          ('bad-create', 'thread', 'thread:example', 1, 'thread.created', ${at}, NULL, 'client', '{', '{}'),
          ('bad-auto-settle', 'thread', 'thread:example', 2, 'thread.settled', ${at},
            'server:auto-settle:example', 'server', '{', '{}'),
          ('bad-settle-metadata', 'thread', 'thread:example', 3, 'thread.settled', ${at}, NULL, 'client',
            ${JSON.stringify({ settledAt: at })}, '{'),
          ('bad-response', 'thread', 'thread:example', 4, 'thread.approval-response-requested',
            ${at}, NULL, 'client', '{', '{}'),
          ('bad-project', 'project', 'project:example', 1, 'project.created', ${at}, NULL, 'client', '{', '{}'),
          ('bad-project-update', 'project', 'project:example', 2, 'project.meta-updated',
            ${at}, NULL, 'client', '{', '{}')
      `;
      yield* sql`
        INSERT INTO projection_thread_activities (activity_id, thread_id, tone, kind, summary, payload_json, created_at)
        VALUES ('bad-request', 'thread:example', 'info', 'approval.requested', 'Request', '{', ${at}),
          ('bad-resolution', 'thread:example', 'info', 'approval.resolved', 'Resolution', '{', ${at}),
          ('bad-failure', 'thread:example', 'info', 'provider.approval.respond.failed', 'Failure', '{', ${at})
      `;
      yield* sql`
        INSERT INTO projection_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
        VALUES ('project:example', 'Acme', '/work/acme', '{', ${at}, ${at})
      `;
      const events = sql`SELECT event_id, payload_json, metadata_json FROM orchestration_events ORDER BY event_id`;
      const before = yield* events;
      yield* runMigrations({ toMigrationInclusive: 54 });
      assert.deepStrictEqual(
        yield* sql`SELECT count(*) AS count FROM projection_thread_activities WHERE payload_json = '{'`,
        [{ count: 3 }],
      );
      yield* runMigrations();
      assert.deepStrictEqual(yield* events, before);
      assert.deepStrictEqual(yield* sql`SELECT scripts_json FROM projection_projects`, [
        { scripts_json: "{" },
      ]);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("refuses to start when another migration took a V2 id", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 54 });
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name) VALUES (55, 'FutureMainMigration')
      `;
      const before = yield* history;

      assert.deepStrictEqual(yield* runMigrations({ toMigrationInclusive: 54 }), []);
      const exit = yield* Effect.exit(runMigrations());

      assert.isTrue(Exit.isFailure(exit));
      assert.include(String(exit), "55_OrchestrationV2 (recorded: FutureMainMigration)");
      assert.deepStrictEqual(yield* history, before);
      assert.strictEqual(yield* v2TableCount, 0);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("refuses to start when a later id would skip V2 migrations", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 54 });
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name)
        VALUES (${newerMigrationId}, 'FutureMainMigration')
      `;
      const before = yield* history;

      const exit = yield* Effect.exit(runMigrations());

      assert.isTrue(Exit.isFailure(exit));
      for (const [id, name] of v2Migrations) {
        assert.include(String(exit), `${id}_${name} (recorded: nothing)`);
      }
      assert.deepStrictEqual(yield* history, before);
      assert.strictEqual(yield* v2TableCount, 0);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect.each([54, 85, 87])(
    "upgrades a database at exactly %s, then rechecks it without a write lock",
    (throughId) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* runMigrations({ toMigrationInclusive: throughId });
        assert.deepStrictEqual(
          yield* runMigrations(),
          migrationManifest.filter(([id]) => id > throughId),
        );
        assert.deepStrictEqual(yield* history, migrationManifest);
        assert.isAbove(yield* v2TableCount, 0);

        // query_only rejects BEGIN IMMEDIATE, which CLI startup would otherwise take on the live database.
        yield* sql`PRAGMA query_only = ON`;
        assert.deepStrictEqual(yield* runMigrations(), []);
        assert.deepStrictEqual(yield* history, migrationManifest);
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("drops the unused correlation index and keeps correlation values", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 54 });
      yield* sql`
        INSERT INTO orchestration_events (
          event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at,
          command_id, causation_event_id, correlation_id, actor_kind, payload_json, metadata_json
        )
        VALUES (
          'event-1', 'thread', 'thread-1', 0, 'thread.created', '2026-01-01T00:00:00.000Z',
          'command-1', NULL, 'correlation-1', 'client', '{}', '{}'
        )
      `;

      yield* runMigrations();

      const indexes = yield* sql<{ readonly name: string }>`
        SELECT name FROM sqlite_master
        WHERE type = 'index' AND tbl_name = 'orchestration_events' AND sql IS NOT NULL
      `;
      const indexNames = indexes.map((row) => row.name);
      assert.notInclude(indexNames, "idx_orch_events_correlation_id");
      for (const kept of [
        "idx_orch_events_stream_version",
        "idx_orch_events_stream_sequence",
        "idx_orch_events_command_id",
        "idx_orchestration_events_agent_stream_sequence",
      ]) {
        assert.include(indexNames, kept);
      }
      const events = yield* sql<{ readonly correlation_id: string | null }>`
        SELECT correlation_id FROM orchestration_events WHERE event_id = 'event-1'
      `;
      assert.deepStrictEqual(events, [{ correlation_id: "correlation-1" }]);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect.each([30, 54])("still starts with a site-local migration at id %s", (id) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 54 });
      yield* sql`
        UPDATE effect_sql_migrations SET name = 'SiteLocalMigration' WHERE migration_id = ${id}
      `;

      assert.deepStrictEqual(yield* runMigrations(), v2Migrations);
      assert.isAbove(yield* v2TableCount, 0);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("only checks V2 migrations within the requested limit", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 55 });
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name)
        VALUES (56, 'SiteLocalMigration'), (${newerMigrationId}, 'NewerV2Migration')
      `;
      const before = yield* history;

      assert.deepStrictEqual(yield* runMigrations({ toMigrationInclusive: 55 }), []);
      const exit = yield* Effect.exit(runMigrations({ toMigrationInclusive: 56 }));
      assert.isTrue(Exit.isFailure(exit));
      assert.include(
        String(exit),
        "56_RemoveRedundantProjectionIndexes (recorded: SiteLocalMigration)",
      );
      assert.notInclude(String(exit), "57_ScheduledTaskWebhooks");
      assert.deepStrictEqual(yield* history, before);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("keeps the migrations that finished before a later one failed", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 81 });
      yield* sql`CREATE TABLE orchestration_v2_projection_turn_item_counts (thread_id TEXT)`;

      const exit = yield* Effect.exit(runMigrations());

      assert.isTrue(Exit.isFailure(exit));
      assert.deepStrictEqual(
        yield* history,
        migrationManifest.filter(([id]) => id <= 89),
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("reapplies peer link migrations whose ledger rows are missing", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 72 });
      yield* sql`DELETE FROM effect_sql_migrations WHERE migration_id BETWEEN 70 AND 72`;

      assert.deepStrictEqual(
        yield* runMigrations(),
        migrationManifest.filter(([id]) => id >= 70),
      );
      assert.deepStrictEqual(yield* history, migrationManifest);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("still starts after a newer build recorded a later V2 migration", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name)
        VALUES (${newerMigrationId}, 'NewerV2Migration')
      `;

      assert.deepStrictEqual(yield* runMigrations(), []);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );
});

// A turn's start names one of these indexes, so without it no turn would start.
it.effect.each([
  { from: "nothing", migration: null },
  { from: "a backup at migration 155", migration: 155 },
  { from: "a backup at migration 156", migration: 156 },
  { from: "a backup of this version", migration: newerMigrationId - 1 },
])("opening a database from $from leaves the partial indexes that queries need", ({ migration }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped();
    const restored = path.join(directory, "restored.sqlite");
    if (migration !== null) {
      const live = path.join(directory, "live.sqlite");
      yield* runMigrations({ toMigrationInclusive: migration }).pipe(
        Effect.provide(NodeSqliteClient.layer({ filename: live })),
      );
      yield* Effect.acquireUseRelease(
        Effect.sync(() => new NodeSqlite.DatabaseSync(live, { readOnly: true })),
        (database) => Effect.promise(() => NodeSqlite.backup(database, restored)),
        (database) => Effect.sync(() => database.close()),
      );
    }
    const indexes = Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return yield* sql<{ readonly name: string; readonly sql: string }>`
        SELECT name, sql FROM sqlite_master WHERE name IN (
          'orchestration_v2_projection_messages_slash_idx',
          'orchestration_v2_projection_threads_unsettled_idx'
        ) ORDER BY name`;
    });
    const opened = yield* indexes.pipe(Effect.provide(SqlitePersistence.layerFromPath(restored)));
    assert.lengthOf(opened, 2);
    assert.deepEqual(
      opened,
      yield* indexes.pipe(Effect.provide(SqlitePersistence.layerMemoryMigrated)),
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

// The npm launcher reads the highest migration id from these file names.
it.effect("registers every migration file", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = path.join(import.meta.dirname, "Migrations");
    const files = (yield* fs.readDirectory(dir)).flatMap((name) => {
      const match = /^(\d+)_(\w+)\.ts$/.exec(name);
      return match ? [[Number(match[1]), match[2]] as const] : [];
    });
    assert.deepStrictEqual(
      files.toSorted(([a], [b]) => a - b),
      migrationManifest,
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);

it("classifies every migration explicitly for local-update backups", () => {
  assert.deepStrictEqual(
    migrationClassifications.map(({ id, name }) => [id, name] as const),
    migrationManifest,
  );
  for (const entry of migrationClassifications)
    assert.strictEqual(typeof entry.destructive, "boolean");
});
