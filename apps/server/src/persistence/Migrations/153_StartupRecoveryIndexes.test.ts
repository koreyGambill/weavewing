import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@weave/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { runMigrations } from "../Migrations.ts";
import StartupRecoveryIndexes from "./153_StartupRecoveryIndexes.ts";

const indexes = {
  runs: "runs_checkpoint_pending_idx",
  provider_threads: "provider_threads_unsettled_idx",
  native: "subagents_live_native_idx",
  tasks: "subagents_without_result_idx",
  context_transfers: "context_transfers_subagent_result_idx",
};

/** The rows each index holds, read from the index itself. */
const indexedRows = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const ids = (rows: ReadonlyArray<{ readonly id: string }>) =>
    rows.map((row) => row.id).toSorted();
  return {
    runs: ids(
      yield* sql<{ readonly id: string }>`
      SELECT run_id AS id FROM orchestration_v2_projection_runs
        INDEXED BY orchestration_v2_projection_runs_checkpoint_pending_idx
      WHERE CASE WHEN status = 'completed' AND json_valid(payload_json)
        THEN json_extract(payload_json, '$.checkpointPending') IS 1
        ELSE 0 END`,
    ),
    provider_threads: ids(
      yield* sql<{ readonly id: string }>`
      SELECT provider_thread_id AS id FROM orchestration_v2_projection_provider_threads
        INDEXED BY orchestration_v2_projection_provider_threads_unsettled_idx
      WHERE status = 'active'
        OR CASE WHEN json_valid(payload_json)
          THEN json_array_length(payload_json, '$.pendingBackgroundTasks') > 0
          ELSE 0 END`,
    ),
    native: ids(
      yield* sql<{ readonly id: string }>`
      SELECT subagent_id AS id FROM orchestration_v2_projection_subagents
        INDEXED BY orchestration_v2_projection_subagents_live_native_idx
      WHERE origin = 'provider_native' AND status IN ('pending', 'running', 'waiting')`,
    ),
    tasks: ids(
      yield* sql<{ readonly id: string }>`
      SELECT subagent_id AS id FROM orchestration_v2_projection_subagents
        INDEXED BY orchestration_v2_projection_subagents_without_result_idx
      WHERE CASE WHEN json_valid(payload_json)
        THEN json_extract(payload_json, '$.origin') = 'app_owned'
          AND json_extract(payload_json, '$.result') IS NULL
        ELSE 0 END`,
    ),
    context_transfers: ids(
      yield* sql<{ readonly id: string }>`
      SELECT source_thread_id AS id FROM orchestration_v2_projection_context_transfers
        INDEXED BY orchestration_v2_projection_context_transfers_subagent_result_idx
      WHERE type = 'subagent_result'`,
    ),
  };
});

const insertRun = Effect.fnUntraced(function* (id: string, status: string, payload: string) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO orchestration_v2_projection_runs (
      run_id, thread_id, ordinal, provider, status, requested_at, payload_json
    ) VALUES (${id}, ${`thread:${id}`}, 1, 'codex', ${status}, '', ${payload})`;
});

it.layer(NodeSqliteClient.layer({ filename: ":memory:" }))("153_StartupRecoveryIndexes", (it) => {
  it.effect("indexes only unfinished work, in rows from before and after, readable or not", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 152 });
      yield* insertRun("pending", "completed", '{"checkpointPending":true}');
      yield* insertRun("settled", "completed", "{}");
      yield* insertRun("broken", "completed", "{broken");
      yield* insertRun("failed", "failed", '{"checkpointPending":true}');
      for (const [id, status, payload] of [
        ["active", "active", "{broken"],
        ["background", "idle", '{"pendingBackgroundTasks":[{"id":"task"}]}'],
        ["idle", "idle", '{"pendingBackgroundTasks":[]}'],
        ["broken", "idle", "{broken"],
      ] as const) {
        yield* sql`INSERT INTO orchestration_v2_projection_provider_threads (
            provider_thread_id, provider, status, updated_at, payload_json
          ) VALUES (${id}, 'codex', ${status}, '', ${payload})`;
      }
      for (const [id, origin, status, payload] of [
        ["native-live", "provider_native", "running", '{"origin":"provider_native"}'],
        ["native-done", "provider_native", "completed", '{"origin":"provider_native"}'],
        ["task-open", "app_owned", "completed", '{"origin":"app_owned","result":null}'],
        ["task-done", "app_owned", "completed", '{"origin":"app_owned","result":"done"}'],
        ["task-broken", "app_owned", "completed", "{broken"],
      ] as const) {
        yield* sql`INSERT INTO orchestration_v2_projection_subagents (
            subagent_id, thread_id, parent_node_id, provider, origin, status, updated_at,
            payload_json
          ) VALUES (${id}, 'thread', 'node', 'codex', ${origin}, ${status}, '', ${payload})`;
      }
      for (const [id, type] of [
        ["delivered", "subagent_result"],
        ["forked", "fork"],
      ] as const) {
        yield* sql`INSERT INTO orchestration_v2_projection_context_transfers (
            context_transfer_id, source_thread_id, target_thread_id, type, status, updated_at,
            payload_json
          ) VALUES (${id}, ${id}, 'parent', ${type}, '', '', '{}')`;
      }

      yield* runMigrations();
      const expected = {
        runs: ["pending"],
        provider_threads: ["active", "background"],
        native: ["native-live"],
        tasks: ["task-open"],
        context_transfers: ["delivered"],
      };
      assert.deepEqual(yield* indexedRows, expected);

      // Work that starts or ends later moves in and out.
      yield* insertRun("later", "completed", '{"checkpointPending":true}');
      yield* sql`UPDATE orchestration_v2_projection_runs SET payload_json = '{}'
        WHERE run_id = 'pending'`;
      yield* sql`UPDATE orchestration_v2_projection_subagents
        SET payload_json = json_set(payload_json, '$.result', 'done') WHERE subagent_id = 'task-open'`;
      const changed = { ...expected, runs: ["later"], tasks: [] };
      assert.deepEqual(yield* indexedRows, changed);

      // A database that has the indexes without the record keeps them as they are.
      yield* sql`DELETE FROM effect_sql_migrations WHERE migration_id >= 153`;
      yield* runMigrations({ toMigrationInclusive: 153 });
      assert.deepEqual(yield* indexedRows, changed);
      yield* StartupRecoveryIndexes;
      assert.lengthOf(
        yield* sql`SELECT name FROM sqlite_master WHERE type = 'index' AND name IN ${sql.in(
          Object.values(indexes).map((name) => `orchestration_v2_projection_${name}`),
        )}`,
        5,
      );
    }),
  );
});
