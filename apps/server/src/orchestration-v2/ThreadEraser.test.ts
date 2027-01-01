// @effect-diagnostics nodeBuiltinImport:off
import * as NodeSqlite from "node:sqlite";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  type BackgroundPolicySnapshot,
  OrchestrationV2ConversationMessage,
  OrchestrationV2ProviderThread,
  OrchestrationV2ProviderTurn,
  OrchestrationV2Run,
  OrchestrationV2RunAttempt,
  OrchestrationV2Subagent,
  RunId,
  ScheduledTaskId,
  ThreadId,
  UsageDay,
} from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as SqlClient from "effect/sql/SqlClient";

import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as ServerConfig from "../config.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as AutomationLimits from "../scheduledTasks/AutomationLimits.ts";
import * as RunHistory from "../scheduledTasks/RunHistory.ts";
import { readAppSpend } from "../usage/appSpend.ts";
import { readThreadCost } from "../usage/threadCost.ts";
import * as UsageService from "../usage/UsageService.ts";
import { annotationPath } from "../threadWorkspace/ThreadMarks.ts";
import { threadWorkspaceFile } from "../threadWorkspace/ThreadWorkspace.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import { readDeletionScope } from "./deletionScope.ts";
import { staysInForks } from "./shownByLiveForks.ts";
import { THREAD_ERASURE } from "./threadErasure.ts";
import * as ThreadEraser from "./ThreadEraser.ts";

const layerConfig = ServerConfig.layerTest(process.cwd(), { prefix: "thread-eraser-" });
const layerTest = Layer.mergeAll(
  Sqlite.layerConfig,
  Layer.mock(ProjectionStore.ProjectionStoreV2)({
    getRemovableAttachmentIds: (_threadId, attachmentIds) => Effect.succeed(attachmentIds),
  }),
).pipe(Layer.provideMerge(layerConfig), Layer.provideMerge(NodeServices.layer));

const AT = "2026-06-10T12:00:00.000Z";
type Row = Readonly<Record<string, unknown>>;

/** Made by the database itself, or written below with a content that fits. */
const NOT_FILLED = new Set([
  "orchestration_v2_projection_threads",
  "orchestration_events",
  "orchestration_v2_projection_metadata",
  "effect_sql_migrations",
  "sqlite_sequence",
]);

/** In tables that keep their rows, the columns that hold words; the others are ids and folders. */
const WORDS = /title$|^last_error$/;

interface Made {
  readonly deleted?: boolean;
  readonly marked?: boolean;
  readonly forkOf?: ThreadId;
  readonly lineage?: Row;
}

const makeThreads = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  let counter = 0;
  // What a status may be doesn't matter here, only whose row it is.
  yield* sql`PRAGMA ignore_check_constraints = ON`;
  yield* sql`PRAGMA foreign_keys = OFF`;
  const columns = yield* sql<{
    readonly table: string;
    readonly name: string;
    readonly type: string;
  }>`
    SELECT tables.name AS "table", columns.name, columns.type
    FROM sqlite_master AS tables, pragma_table_info(tables.name) AS columns
    WHERE tables.type = 'table'`;
  const tables = Map.groupBy(columns, ({ table }) => table);

  const insert = (table: string, row: Row) => sql`INSERT INTO ${sql(table)} ${sql.insert(row)}`;

  /** A row in every table that the list says a thread's words are in, each column with the word. */
  const fill = Effect.fn("test.fill")(function* (id: ThreadId, word: string, run: number) {
    for (const [table, fate] of Object.entries(THREAD_ERASURE)) {
      if (NOT_FILLED.has(table) || "follows" in fate || "stays" in fate) continue;
      const owner = "erased" in fate ? [fate.erased].flat()[0]! : fate.emptied;
      const holdsIds = table === "orchestration_v2_projection_context_transfers";
      const fixed: Row = {
        ordinal: run,
        run_id: `${id}:run:${run}`,
        target_run_id: `${id}:run:${run}`,
        node_id: `${id}:node:${run}`,
        type: holdsIds ? "subagent_result" : `${word} type`,
        role: "user",
        streaming: 0,
        is_streaming: 0,
        status: "failed",
        [owner]: id,
      };
      const row = Object.fromEntries(
        tables.get(table)!.map(({ name, type }) => {
          counter += 1;
          if (name in fixed) return [name, fixed[name]];
          if (name.endsWith("_at")) return [name, AT];
          if (type === "INTEGER" || type === "REAL") return [name, counter];
          if (name.endsWith("_json"))
            return [name, JSON.stringify(holdsIds ? { error: word } : { text: word })];
          if (/_(id|key)$/.test(name)) return [name, `${id}:${counter}`];
          return [name, "erased" in fate || WORDS.test(name) ? `${word} ${name}` : name];
        }),
      );
      // Some tables hold one row for a thread.
      yield* sql`INSERT OR IGNORE INTO ${sql(table)} ${sql.insert(row)}`;
    }
  });

  const thread = Effect.fn("test.thread")(function* (name: string, word: string, made: Made = {}) {
    const id = ThreadId.make(name);
    const payload = {
      createdBy: "user",
      creationSource: "web",
      id,
      projectId: "project-1",
      title: `${word} title`,
      providerInstanceId: "codex",
      modelSelection: { instanceId: "codex", model: "gpt-5.4" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: "feature",
      worktreePath: "/workspace/feature",
      activeProviderThreadId: null,
      sidebarGroup: `${word} group`,
      lineage: {
        parentThreadId: made.forkOf ?? null,
        relationshipToParent: made.forkOf === undefined ? null : "fork",
        rootThreadId: made.forkOf ?? id,
        ...made.lineage,
      },
      forkedFrom:
        made.forkOf === undefined
          ? null
          : { type: "run", threadId: made.forkOf, runId: `${made.forkOf}:run:1` },
      createdAt: AT,
      updatedAt: AT,
      archivedAt: null,
      deletedAt: made.deleted ? AT : null,
      ...(made.marked ? { eraseRequestedAt: AT } : {}),
    };
    yield* insert("orchestration_v2_projection_threads", {
      thread_id: id,
      project_id: "project-1",
      title: payload.title,
      default_provider: "codex",
      runtime_mode: payload.runtimeMode,
      interaction_mode: payload.interactionMode,
      created_at: AT,
      updated_at: AT,
      deleted_at: payload.deletedAt,
      payload_json: JSON.stringify(payload),
    });
    const events = [
      ["thread.created", payload],
      ["message.updated", { text: `${word} was said` }],
      ...(made.deleted ? [["thread.deleted", payload] as const] : []),
      ["provider-session.updated", { text: `${word} last event` }],
    ] as const;
    for (const [version, [type, body]] of events.entries())
      yield* insert("orchestration_events", {
        event_id: `${id}:event:${version}`,
        aggregate_kind: "thread",
        stream_id: id,
        stream_version: version,
        event_type: type,
        occurred_at: AT,
        actor_kind: "server",
        payload_json: JSON.stringify(body),
        metadata_json: "{}",
        application_event_version: 2,
      });
    if (made.forkOf !== undefined)
      yield* insert("orchestration_v2_projection_context_transfers", {
        context_transfer_id: `${id}:transfer`,
        source_thread_id: made.forkOf,
        target_thread_id: id,
        type: "fork",
        status: "consumed",
        updated_at: AT,
        payload_json: "{}",
      });
    yield* fill(id, word, 1);
    yield* fill(id, `${word}later`, 2);
    return id;
  });
  return { thread, insert };
});

/** Every row of every table that names the thread or holds the word. */
const rowsOf = Effect.fn("test.rowsOf")(function* (id: ThreadId) {
  const sql = yield* SqlClient.SqlClient;
  const rows: Array<readonly [string, string]> = [];
  for (const table of Object.keys(THREAD_ERASURE)) {
    if (table.startsWith("orchestration_v2_message_search_")) continue;
    for (const row of yield* sql<Row>`SELECT * FROM ${sql(table)}`) {
      const text = JSON.stringify(row);
      if (text.includes(id)) rows.push([table, text]);
    }
  }
  return rows;
});

const isInTheFile = Effect.fn("test.isInTheFile")(function* (word: string) {
  const sql = yield* SqlClient.SqlClient;
  const fs = yield* FileSystem.FileSystem;
  const { dbPath } = yield* ServerConfig.ServerConfig;
  yield* sql`PRAGMA wal_checkpoint(TRUNCATE)`;
  const files = [dbPath, `${dbPath}-wal`];
  const found = yield* Effect.forEach(files, (file) =>
    fs.readFile(file).pipe(
      Effect.map((bytes) => Buffer.from(bytes).includes(word)),
      Effect.orElseSucceed(() => false),
    ),
  );
  return found.includes(true);
});

/** What a fork shows of its source. */
const SHOWN = /_projection_(messages|turn_items|runs|plans)$/;

/** As a person's deletion leaves a thread. */
const deleteForGood = (id: ThreadId) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) => sql`UPDATE orchestration_v2_projection_threads
      SET deleted_at = ${AT},
        payload_json = json_set(payload_json, '$.deletedAt', ${AT}, '$.eraseRequestedAt', ${AT})
      WHERE thread_id = ${id}`,
  );

/** What the question before deleting these threads would say. */
const askAbout = Effect.fn("test.askAbout")(function* (ids: ReadonlyArray<ThreadId>) {
  const sql = yield* SqlClient.SqlClient;
  const scopes = yield* Effect.forEach(ids, (threadId) => readDeletionScope(sql)({ threadId }));
  const going = scopes.flatMap(({ threads }) => threads);
  return {
    hasSideChats: going.some(({ id, part }) => part === "side-chat" && !ids.includes(id)),
    hasForks: yield* staysInForks(sql)(going.map(({ id }) => id)),
  };
});

const nothing = { erased: [], shownByForks: [], busy: [], failed: [] };

it.effect("leaves every row of threads that were deleted without the mark", () =>
  Effect.gen(function* () {
    const { thread } = yield* makeThreads;
    const old = yield* Effect.forEach(
      Array.from({ length: 24 }, (_, index) => index),
      (index) => thread(`old-${index + 100}`, "quokka", { deleted: true }),
    );
    const before = yield* Effect.forEach(old, rowsOf);
    assert.isAbove(before[0]!.length, 60);
    const eraser = yield* ThreadEraser.make(Effect.void);
    assert.deepEqual(yield* eraser.look, nothing);

    // A living fork of one of them goes for good.
    const fork = yield* thread("fork-of-old", "numbat", {
      deleted: true,
      marked: true,
      forkOf: old[0]!,
    });
    const withFork = yield* Effect.forEach(old, rowsOf);
    assert.deepEqual(yield* eraser.look, { ...nothing, erased: [fork] });
    yield* eraser.forget("person");
    assert.deepEqual(yield* eraser.look, nothing);
    const rest = (rows: ReadonlyArray<readonly [string, string]>) =>
      rows.filter(([, text]) => !text.includes(fork));
    assert.deepEqual((yield* Effect.forEach(old, rowsOf)).map(rest), withFork.map(rest));
    assert.deepEqual((yield* Effect.forEach(old, rowsOf)).map(rest), before);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("erases a marked thread from the tables, the search and the files", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const config = yield* ServerConfig.ServerConfig;
    const { thread } = yield* makeThreads;
    const gone = yield* thread("gone", "quokka", { deleted: true, marked: true });
    const alive = yield* thread("alive", "numbat");
    const aliveRows = yield* rowsOf(alive);
    const workspaces = path.join(config.stateDir, "thread-workspaces");
    const logs = path.dirname(config.providerEventLogPath);
    const files = [
      path.join(workspaces, threadWorkspaceFile(gone)),
      annotationPath(config.stateDir, gone, path),
      path.join(logs, "events.gone.log"),
      path.join(logs, "events.gone.log.1"),
      path.join(workspaces, threadWorkspaceFile(alive)),
      annotationPath(config.stateDir, alive, path),
      path.join(logs, "events.alive.log"),
      path.join(logs, "events.gone-too.log"),
    ];
    yield* fs.makeDirectory(workspaces, { recursive: true });
    yield* fs.makeDirectory(logs, { recursive: true });
    yield* fs.makeDirectory(path.join(config.stateDir, "thread-marks"), { recursive: true });
    for (const file of files) yield* fs.writeFileString(file, "quokka");
    assert.isTrue(yield* isInTheFile("quokka"));

    const eraser = yield* ThreadEraser.make(Effect.void);
    assert.deepEqual(yield* eraser.look, { ...nothing, erased: [gone] });
    yield* eraser.forget("person");

    assert.isFalse(yield* isInTheFile("quokka"));
    // The index holds a text in pieces of three letters.
    assert.isFalse(yield* isInTheFile("uok"));
    assert.isTrue(yield* isInTheFile("numbat"));
    assert.deepEqual(yield* rowsOf(alive), aliveRows);
    const left = Map.groupBy(yield* rowsOf(gone), ([table]) => table);
    assert.deepEqual(Object.fromEntries([...left].map(([table, rows]) => [table, rows.length])), {
      orchestration_events: 3,
      orchestration_v2_effect_outbox: 2,
      orchestration_v2_projection_context_transfers: 2,
      orchestration_v2_projection_provider_turns: 2,
      orchestration_v2_projection_threads: 1,
      orchestration_v2_thread_launch_workflows: 2,
      storage_cleanup_removals: 2,
    });
    assert.deepEqual(yield* Effect.forEach(files, (file) => fs.exists(file)), [
      false,
      false,
      false,
      false,
      true,
      true,
      true,
      true,
    ]);
    assert.deepEqual(yield* eraser.look, nothing);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("keeps what a live fork shows, and finishes once the fork is gone", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const { thread } = yield* makeThreads;
    const source = yield* thread("source", "quokka", { deleted: true, marked: true });
    const fork = yield* thread("fork", "numbat", { forkOf: source });
    const words = sql<{ readonly text: string }>`
      SELECT payload_json AS text FROM orchestration_v2_projection_messages
      WHERE thread_id = ${source}`.pipe(Effect.map((rows) => rows.map(({ text }) => text)));
    const eraser = yield* ThreadEraser.make(Effect.void);

    assert.deepEqual(yield* eraser.look, { ...nothing, shownByForks: [source] });
    assert.deepEqual(yield* words, [JSON.stringify({ text: "quokka" })]);
    yield* eraser.forget("person");
    assert.isFalse(yield* isInTheFile("quokka was said"));
    // Another look has nothing to delete, so it orders no rewrite of the whole index either.
    yield* eraser.look;
    assert.lengthOf(
      yield* sql`SELECT 1 FROM orchestration_v2_projection_metadata
        WHERE projection_name = 'erased-words-in-search'`,
      0,
    );

    yield* deleteForGood(fork);
    yield* sql`UPDATE orchestration_v2_effect_outbox SET status = 'pending'
      WHERE thread_id = ${fork}`;
    // The fork's clean-up still reads which files of the source nobody shows any more.
    assert.deepEqual(yield* eraser.look, { ...nothing, busy: [fork, source] });
    assert.lengthOf(yield* words, 1);

    yield* sql`UPDATE orchestration_v2_effect_outbox SET status = 'succeeded'
      WHERE thread_id = ${fork}`;
    assert.deepEqual(yield* eraser.look, { ...nothing, erased: [fork, source] });
    assert.isFalse(yield* isInTheFile("quokka"));
  }).pipe(Effect.provide(layerTest)),
);

it.effect("keeps what an old deleted fork shows, and every row of that fork", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const { thread } = yield* makeThreads;
    const source = yield* thread("source", "quokka", { deleted: true, marked: true });
    // Deleted with the promise that its words stay, and so was a fork of that one.
    const old = yield* thread("old-fork", "numbat", { deleted: true, forkOf: source });
    const further = yield* thread("further", "numbat", { deleted: true, forkOf: old });
    const shown = Effect.map(rowsOf(source), (rows) =>
      rows.filter(([table, text]) => SHOWN.test(table) && text.includes("source:run:1")),
    );
    const before = yield* Effect.all([rowsOf(old), rowsOf(further), shown]);
    assert.lengthOf(before[2], 4);
    const eraser = yield* ThreadEraser.make(Effect.void);
    assert.deepEqual(yield* eraser.look, { ...nothing, shownByForks: [source] });
    assert.deepEqual(yield* Effect.all([rowsOf(old), rowsOf(further), shown]), before);
    assert.isTrue(yield* staysInForks(sql)([source]));

    // Once both are deleted for good, nothing holds the source any more.
    yield* deleteForGood(old);
    // The fork below still shows a part of both.
    assert.deepEqual(yield* eraser.look, { ...nothing, shownByForks: [old, source] });
    assert.deepEqual(yield* shown, before[2]);
    yield* deleteForGood(further);
    yield* eraser.look;
    assert.deepEqual(yield* eraser.look, nothing);
    assert.lengthOf(yield* shown, 0);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("keeps what a fork of an earlier conversation shows, and says so in the question", () =>
  Effect.gen(function* () {
    const { thread } = yield* makeThreads;
    const ask = askAbout;
    const source = yield* thread("source", "quokka");
    // A rewind leaves a side chat behind that shows its source's history.
    const earlier = yield* thread("earlier", "quokka", {
      forkOf: source,
      lineage: { sideChat: true, contextArchive: { fromRunOrdinal: 1, throughRunOrdinal: 1 } },
    });
    // It goes along with its thread, so by itself it holds no copy.
    assert.deepEqual(yield* ask([source]), { hasSideChats: true, hasForks: false });
    const fork = yield* thread("fork", "numbat", { forkOf: earlier });
    assert.deepEqual(yield* ask([source]), { hasSideChats: true, hasForks: true });
    assert.deepEqual(yield* ask([source, earlier, fork]), { hasSideChats: false, hasForks: false });

    const shown = Effect.map(Effect.all([rowsOf(source), rowsOf(earlier)]), (rows) =>
      rows.flat().filter(([table, text]) => SHOWN.test(table) && text.includes(":run:1")),
    );
    const before = yield* shown;
    assert.lengthOf(before, 8);
    for (const id of [source, earlier]) yield* deleteForGood(id);
    const eraser = yield* ThreadEraser.make(Effect.void);
    assert.deepEqual(yield* eraser.look, { ...nothing, shownByForks: [earlier, source] });
    assert.deepEqual(yield* shown, before);
    yield* deleteForGood(fork);
    assert.lengthOf((yield* eraser.look).erased, 3);
    assert.lengthOf(yield* shown, 0);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("keeps the conversation that a helper was started with, until the helper goes", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const { thread, insert } = yield* makeThreads;
    const source = yield* thread("source", "quokka", { deleted: true, marked: true });
    const helper = yield* thread("helper", "numbat", {
      lineage: { parentThreadId: source, relationshipToParent: "subagent" },
    });
    // A helper names the node that started it. Only the transfer knows the conversation.
    yield* sql`UPDATE orchestration_v2_projection_threads
      SET payload_json = json_set(payload_json, '$.forkedFrom', json('{"type":"node","nodeId":"n"}'))
      WHERE thread_id = ${helper}`;
    yield* insert("orchestration_v2_projection_context_transfers", {
      context_transfer_id: "start",
      source_thread_id: source,
      target_thread_id: helper,
      type: "fork",
      status: "pending",
      updated_at: AT,
      payload_json: JSON.stringify({ sourcePoint: { threadId: source, runId: "source:run:1" } }),
    });
    const words = sql<{ readonly text: string }>`
      SELECT payload_json AS text FROM orchestration_v2_projection_messages
      WHERE thread_id = ${source}`.pipe(Effect.map((rows) => rows.map(({ text }) => text)));
    const eraser = yield* ThreadEraser.make(Effect.void);
    // Until the helper's first turn all of it may still be needed.
    assert.deepEqual(yield* eraser.look, { ...nothing, shownByForks: [source] });
    assert.lengthOf(yield* words, 2);
    // A copy as text stays in this state for good.
    yield* sql`UPDATE orchestration_v2_projection_context_transfers SET status = 'resolved_portable'
      WHERE context_transfer_id = 'start'`;
    assert.isTrue(yield* staysInForks(sql)([source]));
    assert.deepEqual(yield* eraser.look, { ...nothing, shownByForks: [source] });
    assert.deepEqual(yield* words, [JSON.stringify({ text: "quokka" })]);
    yield* deleteForGood(helper);
    assert.lengthOf((yield* eraser.look).erased, 2);
    assert.lengthOf(yield* words, 0);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("asks again whether there is a search index after a check that failed", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const { thread } = yield* makeThreads;
    const gone = yield* thread("gone", "quokka", { deleted: true, marked: true });
    let failures = 1;
    const flaky = new Proxy(sql, {
      apply: (target, self, args: [ReadonlyArray<string>]) =>
        Array.isArray(args[0]) && args[0].join("").includes("sqlite_master") && failures-- > 0
          ? Effect.die("disk busy")
          : Reflect.apply(target as never, self, args),
    });
    const eraser = yield* ThreadEraser.make(Effect.void).pipe(
      Effect.provideService(SqlClient.SqlClient, flaky),
    );
    assert.deepEqual(yield* eraser.look, { ...nothing, busy: [gone] });
    assert.deepEqual(yield* eraser.look, { ...nothing, erased: [gone] });
  }).pipe(Effect.provide(layerTest)),
);

it.effect("waits until what was brought back from a side chat is delivered", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const { thread, insert } = yield* makeThreads;
    const main = yield* thread("main", "numbat");
    const chat = yield* thread("chat", "quokka", { deleted: true, marked: true });
    yield* insert("orchestration_v2_projection_context_transfers", {
      context_transfer_id: "back",
      source_thread_id: chat,
      target_thread_id: main,
      type: "merge_back",
      status: "consumed",
      updated_at: AT,
      payload_json: "{}",
    });
    yield* insert("orchestration_v2_projection_context_handoffs", {
      context_handoff_id: "handoff",
      thread_id: main,
      target_run_id: "main:run:2",
      to_provider_thread_id: "session",
      strategy: "fork_delta_summary",
      status: "ready",
      updated_at: AT,
      payload_json: JSON.stringify({ transferId: "back" }),
    });
    const eraser = yield* ThreadEraser.make(Effect.void);
    // Its turn failed, and the next one delivers it.
    assert.isTrue(yield* staysInForks(sql)([chat]));
    assert.deepEqual(yield* eraser.look, { ...nothing, shownByForks: [chat] });
    yield* sql`UPDATE orchestration_v2_projection_context_handoffs
      SET payload_json = json_set(payload_json, '$.delivery', json('{"status":"inline"}'))
      WHERE context_handoff_id = 'handoff'`;
    assert.isFalse(yield* staysInForks(sql)([chat]));
    assert.deepEqual(yield* eraser.look, { ...nothing, erased: [chat] });
  }).pipe(Effect.provide(layerTest)),
);

it.effect("takes a completed later turn for a delivery that an older version didn't record", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const { thread, insert } = yield* makeThreads;
    const main = yield* thread("main", "numbat");
    const chat = yield* thread("chat", "quokka", { deleted: true, marked: true });
    yield* insert("orchestration_v2_projection_context_transfers", {
      context_transfer_id: "back",
      source_thread_id: chat,
      target_thread_id: main,
      type: "merge_back",
      status: "consumed",
      updated_at: AT,
      payload_json: "{}",
    });
    yield* insert("orchestration_v2_projection_context_handoffs", {
      context_handoff_id: "handoff",
      thread_id: main,
      target_run_id: "main:run:1",
      to_provider_thread_id: "session",
      strategy: "fork_delta_summary",
      status: "ready",
      updated_at: AT,
      payload_json: JSON.stringify({ transferId: "back" }),
    });
    const eraser = yield* ThreadEraser.make(Effect.void);
    assert.deepEqual(yield* eraser.look, { ...nothing, shownByForks: [chat] });
    yield* sql`UPDATE orchestration_v2_projection_runs SET status = 'completed'
      WHERE run_id = 'main:run:2'`;
    assert.deepEqual(yield* eraser.look, { ...nothing, erased: [chat] });
  }).pipe(Effect.provide(layerTest)),
);

it.effect("erases a source and its forks in one look, in whichever order they come", () =>
  Effect.gen(function* () {
    const { thread } = yield* makeThreads;
    // All were deleted in the same moment, so the ids decide.
    const made = { deleted: true, marked: true } as const;
    const first = yield* thread("a-source", "quokka", made);
    const middle = yield* thread("c-fork", "quokka", { ...made, forkOf: first });
    const last = yield* thread("b-below", "quokka", { ...made, forkOf: middle });
    const eraser = yield* ThreadEraser.make(Effect.void);
    assert.deepEqual(yield* eraser.look, { ...nothing, erased: [first, last, middle] });
  }).pipe(Effect.provide(layerTest)),
);

it.effect("waits for a copy that has not taken its context yet", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const { thread, insert } = yield* makeThreads;
    const source = yield* thread("source", "quokka", { deleted: true, marked: true });
    const copy = yield* thread("copy", "numbat");
    yield* insert("orchestration_v2_projection_context_transfers", {
      context_transfer_id: "waiting",
      source_thread_id: source,
      target_thread_id: copy,
      type: "fork",
      status: "pending",
      updated_at: AT,
      payload_json: "{}",
    });
    const eraser = yield* ThreadEraser.make(Effect.void);
    // Not as busy, or the worker would look again every minute for as long as nobody writes.
    assert.deepEqual(yield* eraser.look, { ...nothing, shownByForks: [source] });
    yield* sql`UPDATE orchestration_v2_projection_context_transfers SET status = 'consumed'
      WHERE context_transfer_id = 'waiting'`;
    assert.deepEqual(yield* eraser.look, { ...nothing, erased: [source] });
  }).pipe(Effect.provide(layerTest)),
);

it.effect("goes on after a thread that fails, and tries that one again only when asked", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const { thread } = yield* makeThreads;
    const broken = yield* thread("a-broken", "quokka", { deleted: true, marked: true });
    const fine = yield* thread("b-fine", "numbat", { deleted: true, marked: true });
    yield* sql`CREATE TRIGGER refuse BEFORE DELETE ON orchestration_v2_projection_messages
      WHEN old.thread_id = 'a-broken' BEGIN SELECT RAISE(ABORT, 'refused'); END`;
    const eraser = yield* ThreadEraser.make(Effect.void);
    const failures = Stream.runHead(eraser.failures).pipe(Effect.map(Option.getOrUndefined));
    assert.equal(yield* failures, 0);
    // The first failures may pass, so the worker comes back soon and tells nobody.
    assert.deepEqual(yield* eraser.look, { ...nothing, erased: [fine], busy: [broken] });
    assert.deepEqual(yield* eraser.look, { ...nothing, busy: [broken] });
    assert.equal(yield* failures, 0);
    assert.deepEqual(yield* eraser.look, { ...nothing, failed: [broken] });
    assert.equal(yield* failures, 1);
    assert.deepEqual(yield* eraser.tryAgain, { ...nothing, failed: [broken] });
    yield* sql`DROP TRIGGER refuse`;
    assert.deepEqual(yield* eraser.look, { ...nothing, failed: [broken] });
    assert.equal(yield* failures, 1);
    assert.deepEqual(yield* eraser.tryAgain, { ...nothing, erased: [broken] });
    assert.equal(yield* failures, 0);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("starts only after an app is connected, and looks again after a deletion", () =>
  Effect.gen(function* () {
    const done: Array<string> = [];
    let connected = false;
    let forgets = true;
    let busy: ReadonlyArray<ThreadId> = [];
    const deletions = yield* PubSub.unbounded<{
      readonly type: string;
      readonly payload?: Row;
    }>();
    const report = Effect.sync(() => {
      done.push("look");
      return { ...nothing, busy };
    });
    yield* ThreadEraser.start(
      ThreadEraser.ThreadEraser.of({
        look: report,
        tryAgain: report,
        failures: Stream.empty,
        forget: (owedBy) =>
          Effect.sync(() => {
            done.push(`search ${owedBy}`);
            return forgets;
          }),
      }),
    ).pipe(
      Effect.provide(
        Layer.mergeAll(
          Layer.mock(BackgroundPolicy.BackgroundPolicy, {
            snapshot: Effect.sync(
              () => ({ leases: connected ? [{}] : [] }) as unknown as BackgroundPolicySnapshot,
            ),
          }),
          Layer.mock(Orchestrator.OrchestratorV2, {
            streamDomainEvents: Stream.fromPubSub(deletions) as never,
          }),
        ),
      ),
    );
    yield* TestClock.adjust("1 hour");
    assert.deepEqual(done, []);

    connected = true;
    busy = [ThreadId.make("busy")];
    yield* TestClock.adjust("45 seconds");
    assert.deepEqual(done, ["look"]);
    busy = [];
    yield* TestClock.adjust("65 seconds");
    assert.deepEqual(done, ["look", "look"]);
    yield* TestClock.adjust("10 minutes");
    assert.deepEqual(done, ["look", "look", "search anyone"]);
    yield* TestClock.adjust("1 day");
    assert.deepEqual(done, ["look", "look", "search anyone"]);

    yield* PubSub.publish(deletions, { type: "thread.updated" });
    yield* TestClock.adjust("1 hour");
    assert.lengthOf(done, 3);
    yield* PubSub.publish(deletions, { type: "thread.deleted" });
    yield* TestClock.adjust("5 seconds");
    assert.deepEqual(done.slice(3), ["look"]);
    forgets = false;
    yield* TestClock.adjust("10 minutes");
    assert.deepEqual(done.slice(3), ["look", "search person"]);
    // Somebody was reading the database, so the words may still be in its log.
    yield* TestClock.adjust("10 minutes");
    assert.deepEqual(done.slice(5), ["search person"]);
    forgets = true;
    yield* TestClock.adjust("1 day");
    assert.deepEqual(done.slice(6), ["search person"]);

    // A copy took what it needs with its first turn, so its source may go now.
    done.length = 0;
    const copied = (status: string) =>
      PubSub.publish(deletions, {
        type: "context-transfer.updated",
        payload: { type: "fork", status },
      });
    yield* copied("pending");
    yield* TestClock.adjust("5 seconds");
    assert.deepEqual(done, []);
    yield* copied("resolved_portable");
    yield* TestClock.adjust("5 seconds");
    assert.deepEqual(done, ["look"]);
    // And so did a turn that got what was brought back.
    yield* PubSub.publish(deletions, {
      type: "context-handoff.updated",
      payload: { delivery: { status: "inline" } },
    });
    yield* TestClock.adjust("5 seconds");
    assert.deepEqual(done, ["look", "look"]);
    // One deletion after another doesn't put the clean-up off for more than half an hour.
    for (let minute = 0; minute < 35; minute += 5) {
      yield* PubSub.publish(deletions, { type: "thread.deleted" });
      yield* TestClock.adjust("5 minutes");
    }
    assert.include(done, "search person");
  }),
);

it.effect("forgets a helper's words in the search at the start, not after each helper", () =>
  Effect.gen(function* () {
    const { thread } = yield* makeThreads;
    yield* thread("helper", "quokka", {
      deleted: true,
      marked: true,
      lineage: { commentAnswerer: true },
    });
    yield* thread("alive", "numbat");
    const eraser = yield* ThreadEraser.make(Effect.void);
    yield* eraser.look;
    yield* eraser.forget("person");
    assert.isTrue(yield* isInTheFile("uok"));
    yield* eraser.forget("anyone");
    assert.isFalse(yield* isInTheFile("uok"));
  }).pipe(Effect.provide(layerTest)),
);

it.effect(
  "leaves a channel's waiting posts alone when a thread's id reads like the channel's",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const { thread } = yield* makeThreads;
      for (const [task, schedule] of [
        ["listener", { type: "event", event: "channel_post", channelId: "news" }],
        ["watcher", { type: "event", event: "turn_completed" }],
      ] as const) {
        yield* sql`INSERT INTO scheduled_tasks ${sql.insert({
          task_id: task,
          project_id: "project-1",
          title: task,
          prompt: task,
          schedule_json: JSON.stringify(schedule),
          enabled: 1,
          model_selection_json: "{}",
          workspace_strategy_json: "{}",
          runtime_mode: "full-access",
          interaction_mode: "default",
          created_by: "user",
          creation_source: "web",
          created_at: AT,
          updated_at: AT,
          last_run_status: "never",
          run_count: 0,
        })}`;
        for (const subject of ["channel:news", "held:channel:news"])
          yield* sql`INSERT INTO scheduled_task_event_subjects (task_id, subject, event_json)
          VALUES (${task}, ${subject}, '{}')`;
      }
      // A thread that the listener started.
      yield* sql`INSERT INTO scheduled_task_event_subjects (task_id, subject, owned)
      VALUES ('listener', 'started', 1)`;
      for (const name of ["channel:news", "held:channel:news", "started"])
        yield* thread(name, "quokka", { deleted: true, marked: true });
      const eraser = yield* ThreadEraser.make(Effect.void);
      assert.lengthOf((yield* eraser.look).erased, 3);
      assert.deepEqual(
        yield* sql`SELECT task_id, subject FROM scheduled_task_event_subjects ORDER BY subject`,
        [
          { task_id: "listener", subject: "channel:news" },
          { task_id: "listener", subject: "held:channel:news" },
        ],
      );
    }).pipe(Effect.provide(layerTest)),
);

it.effect("counts a thread as erased only once its files are gone", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const config = yield* ServerConfig.ServerConfig;
    const sql = yield* SqlClient.SqlClient;
    const { thread } = yield* makeThreads;
    const withPicture = yield* thread("a", "quokka", { deleted: true, marked: true });
    const picture = path.join(config.attachmentsDir, "picture.png");
    // A folder can't be removed like a file.
    yield* fs.makeDirectory(path.join(`${picture}.txt`, "held"), { recursive: true });
    yield* fs.writeFileString(picture, "quokka");
    yield* sql`UPDATE orchestration_v2_effect_outbox
      SET effect_type = 'attachment.cleanup',
        payload_json = '{"type":"attachment.cleanup","attachmentIds":["picture"]}'
      WHERE rowid = (SELECT MIN(rowid) FROM orchestration_v2_effect_outbox)`;
    const eraser = yield* ThreadEraser.make(Effect.void);
    for (let attempt = 1; attempt < 3; attempt++)
      assert.deepEqual(yield* eraser.look, { ...nothing, busy: [withPicture] });
    assert.deepEqual(yield* eraser.look, { ...nothing, failed: [withPicture] });
    yield* fs.remove(`${picture}.txt`, { recursive: true });
    assert.deepEqual(yield* eraser.tryAgain, { ...nothing, erased: [withPicture] });
    assert.isFalse(yield* fs.exists(picture));

    const withLog = yield* thread("b", "quokka", { deleted: true, marked: true });
    const logs = path.dirname(config.providerEventLogPath);
    yield* fs.remove(logs, { recursive: true, force: true });
    yield* fs.writeFileString(logs, "can't be listed");
    assert.deepEqual(yield* eraser.look, { ...nothing, busy: [withLog] });
    yield* fs.remove(logs);
    assert.deepEqual(yield* eraser.look, { ...nothing, erased: [withLog] });
  }).pipe(Effect.provide(layerTest)),
);

it.effect("owes the clean-up until the database's log is really empty", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const { dbPath } = yield* ServerConfig.ServerConfig;
    const { thread } = yield* makeThreads;
    yield* thread("gone", "quokka", { deleted: true, marked: true });
    const eraser = yield* ThreadEraser.make(Effect.void);
    const isInLog = fs
      .readFile(`${dbPath}-wal`)
      .pipe(Effect.map((bytes) => Buffer.from(bytes).includes("quokka")));
    const reader = new NodeSqlite.DatabaseSync(dbPath);
    reader.exec("BEGIN");
    reader.prepare("SELECT COUNT(*) FROM orchestration_events").get();
    yield* eraser.look;
    assert.isFalse(yield* eraser.forget("person"));
    assert.isTrue(yield* isInLog);
    reader.exec("COMMIT");
    reader.close();
    assert.isTrue(yield* eraser.forget("person"));
    assert.isFalse(yield* isInLog);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("rewrites the search index at most once a day, also after another start", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const { thread } = yield* makeThreads;
    const isInTheIndex = (piece: string) =>
      sql`SELECT 1 FROM orchestration_v2_message_search_data
        WHERE instr(block, CAST(${piece} AS BLOB)) > 0`.pipe(Effect.map((rows) => rows.length > 0));
    yield* thread("first", "quokka", { deleted: true, marked: true });
    yield* thread("alive", "numbat");
    const eraser = yield* ThreadEraser.make(Effect.void);
    yield* eraser.look;
    assert.isTrue(yield* eraser.forget("person"));
    assert.isFalse(yield* isInTheIndex("uok"));

    yield* TestClock.adjust("1 hour");
    const second = yield* thread("second", "gibbon", { deleted: true, marked: true });
    const later = yield* ThreadEraser.make(Effect.void);
    yield* later.look;
    assert.isFalse(yield* later.forget("person"));
    // The rows are empty at once. Only the index still holds pieces of three letters.
    assert.notInclude(JSON.stringify(yield* rowsOf(second)), "gibbon");
    assert.isTrue(yield* isInTheIndex("bbo"));
    yield* TestClock.adjust("22 hours");
    assert.isFalse(yield* later.forget("anyone"));
    yield* TestClock.adjust("1 hour");
    assert.isTrue(yield* later.forget("person"));
    assert.isFalse(yield* isInTheIndex("bbo"));
  }).pipe(Effect.provide(layerTest)),
);

it.effect("leaves the search index of a large database as it is, and keeps owing it", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const fs = yield* FileSystem.FileSystem;
    const { dbPath } = yield* ServerConfig.ServerConfig;
    const { thread } = yield* makeThreads;
    const index = sql<{ readonly block: string }>`
      SELECT CAST(id AS TEXT) AS id, hex(block) AS block
      FROM orchestration_v2_message_search_data ORDER BY orchestration_v2_message_search_data.id`;
    const holdsPiece = Effect.map(index, (rows) =>
      rows.some(({ block }) => block.includes(Buffer.from("uok").toString("hex").toUpperCase())),
    );
    const owed = sql`SELECT projection_name FROM orchestration_v2_projection_metadata
      WHERE projection_name LIKE 'erased-words-%' ORDER BY 1`.pipe(
      Effect.map((rows) => rows.map(({ projection_name }) => projection_name)),
    );
    yield* thread("alive", "numbat");
    yield* thread("gone", "quokka", { deleted: true, marked: true });
    yield* (yield* ThreadEraser.make(Effect.void)).look;
    const [{ bytes }] = (yield* sql`
      SELECT page_count * page_size AS bytes FROM pragma_page_count, pragma_page_size`) as [
      { readonly bytes: number },
    ];

    const before = yield* index;
    const tooLarge = yield* ThreadEraser.make(Effect.void, bytes - 1);
    for (const owedBy of ["person", "anyone"] as const) {
      // Nothing to try again soon, or it would ask all the time.
      assert.isTrue(yield* tooLarge.forget(owedBy));
      assert.deepEqual(yield* index, before);
    }
    assert.isTrue(yield* holdsPiece);
    assert.deepEqual(yield* owed, ["erased-words-in-search"]);
    // The log is emptied as everywhere.
    assert.isFalse(Buffer.from(yield* fs.readFile(`${dbPath}-wal`)).includes("quokka"));

    const justFits = yield* ThreadEraser.make(Effect.void, bytes);
    assert.isTrue(yield* justFits.forget("person"));
    assert.isFalse(yield* holdsPiece);
    assert.deepEqual(yield* owed, ["erased-words-cleaned"]);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("keeps the search index from merging with every batch of messages, and only then", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const { thread } = yield* makeThreads;
    const large = yield* thread("large", "quokka", { deleted: true, marked: true });
    yield* sql`WITH RECURSIVE numbers(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM numbers WHERE n < 300)
      INSERT INTO orchestration_v2_projection_messages
        (message_id, thread_id, role, streaming, created_at, updated_at, payload_json)
      SELECT 'many:' || n, ${large}, 'user', 0, ${AT}, ${AT},
        json_object('text', hex(randomblob(200)))
      FROM numbers`;
    const setting = sql<{ readonly v: number }>`
      SELECT v FROM orchestration_v2_message_search_config WHERE k = 'automerge'`.pipe(
      Effect.map((rows) => rows[0]?.v),
    );
    yield* sql`CREATE TABLE seen (v)`;
    yield* sql`CREATE TRIGGER look AFTER DELETE ON orchestration_v2_projection_messages
      BEGIN
        INSERT INTO seen SELECT v FROM orchestration_v2_message_search_config WHERE k = 'automerge';
      END`;
    const between = new Set<number | undefined>();
    const eraser = yield* ThreadEraser.make(
      setting.pipe(
        Effect.orDie,
        Effect.map((value) => void between.add(value)),
      ),
    );
    yield* eraser.look;
    assert.deepEqual(yield* sql`SELECT DISTINCT v FROM seen`, [{ v: 0 }]);
    // Before the first batch nobody has chosen, and after each it is as usual.
    assert.deepEqual([...between], [undefined, 4]);
    assert.isTrue(yield* eraser.forget("person"));
    yield* sql`INSERT INTO orchestration_v2_message_search(orchestration_v2_message_search)
      VALUES ('integrity-check')`;
  }).pipe(Effect.provide(layerTest)),
);

it("makes batches smaller when they take long, because everybody who writes waits", () => {
  const { nextBatchSize } = ThreadEraser;
  assert.equal(nextBatchSize(50, 50, 5), 100);
  assert.equal(nextBatchSize(200, 200, 5), 200);
  assert.equal(nextBatchSize(50, 20, 5), 50);
  assert.equal(nextBatchSize(50, 50, 21), 25);
  assert.equal(nextBatchSize(1, 1, 500), 1);
});

it.effect("tries again for a moment when somebody is just reading the log", () =>
  Effect.gen(function* () {
    const { dbPath } = yield* ServerConfig.ServerConfig;
    const { thread } = yield* makeThreads;
    yield* thread("gone", "quokka", { deleted: true, marked: true });
    yield* (yield* ThreadEraser.make(Effect.void)).look;
    const reader = new NodeSqlite.DatabaseSync(dbPath);
    reader.exec("BEGIN");
    reader.prepare("SELECT COUNT(*) FROM orchestration_events").get();
    // The pause after the first try, in which the other one finishes.
    let pauses = 0;
    const eraser = yield* ThreadEraser.make(
      Effect.sync(() => {
        if ((pauses += 1) === 1) reader.close();
      }),
    );
    assert.isTrue(yield* eraser.forget("person"));
    assert.isAbove(pauses, 0);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("erases a large thread in small batches, with a pause after each", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const { thread } = yield* makeThreads;
    const large = yield* thread("large", "quokka", { deleted: true, marked: true });
    const count = sql<{ readonly count: number }>`
      SELECT COUNT(*) AS count FROM orchestration_v2_projection_plans
      WHERE thread_id = ${large}`.pipe(Effect.map((rows) => rows[0]!.count));
    yield* sql`WITH RECURSIVE numbers(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM numbers WHERE n < 498)
      INSERT INTO orchestration_v2_projection_plans (plan_id, thread_id, run_id, node_id, kind, status, payload_json)
      SELECT 'many:' || n, thread_id, run_id, node_id, kind, status, payload_json
      FROM numbers, (SELECT * FROM orchestration_v2_projection_plans WHERE thread_id = ${large} LIMIT 1)`;
    const seen = new Set<number>();
    const eraser = yield* ThreadEraser.make(
      count.pipe(
        Effect.orDie,
        Effect.map((left) => void seen.add(left)),
      ),
    );
    yield* eraser.look;
    // It starts small and grows while the batches are quick.
    assert.deepEqual([...seen], [500, 450, 350, 150, 0]);
  }).pipe(Effect.provide(layerTest)),
);

/** Made by what an erased thread used. Its rows must still be what their readers expect. */
const SPEND_ROWS = {
  orchestration_v2_projection_provider_turns: OrchestrationV2ProviderTurn,
  orchestration_v2_projection_provider_threads: OrchestrationV2ProviderThread,
  orchestration_v2_projection_runs: OrchestrationV2Run,
  orchestration_v2_projection_run_attempts: OrchestrationV2RunAttempt,
  orchestration_v2_projection_messages: OrchestrationV2ConversationMessage,
  orchestration_v2_projection_subagents: OrchestrationV2Subagent,
};

it.effect("keeps what an automation's erased threads used, and its limits", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const { thread, insert } = yield* makeThreads;
    const model = "claude-haiku-5-5";
    const task = ScheduledTaskId.make("task:check");
    yield* insert("scheduled_tasks", {
      task_id: task,
      title: "Check",
      prompt: "Check",
      enabled: 1,
      schedule_json: '{"type":"interval","everyMs":3600000}',
      project_id: "project-1",
      workspace_strategy_json: '{"type":"root"}',
      model_selection_json: JSON.stringify({ instanceId: "claudeAgent", model }),
      runtime_mode: "full-access",
      interaction_mode: "default",
      created_by: "user",
      creation_source: "web",
      created_at: AT,
      updated_at: AT,
      last_run_status: "never",
      run_count: 1,
      grant_json: '{"budget":{"maxTokens":1000000},"maxRunsPerHour":5}',
    });
    const lead = yield* thread(`automation-thread:${task}:1`, "quokka");
    const helper = yield* thread("helper", "quokka", {
      lineage: { parentThreadId: lead, relationshipToParent: "subagent" },
    });
    const first = RunId.make(`${lead}:run:1`);
    yield* insert("scheduled_task_runs", {
      id: "history",
      task_id: task,
      started_at: AT,
      status: "running",
      trigger_json: '{"type":"schedule","summary":"On schedule"}',
      thread_id: lead,
      orchestration_run_id: first,
    });
    yield* sql`PRAGMA secure_delete = ON`;
    for (const table of Object.keys(SPEND_ROWS)) yield* sql`DELETE FROM ${sql(table)}`;

    const message = (id: string, run: string, more: Row) =>
      insert("orchestration_v2_projection_messages", {
        message_id: id,
        thread_id: lead,
        run_id: run,
        role: "user",
        streaming: 0,
        created_at: AT,
        updated_at: AT,
        payload_json: JSON.stringify({
          creationSource: "web",
          id,
          threadId: lead,
          runId: run,
          nodeId: null,
          role: "user",
          text: "quokka asked",
          attachments: [],
          streaming: false,
          createdAt: AT,
          updatedAt: AT,
          ...more,
        }),
      });
    const session = Effect.fn("test.session")(function* (id: ThreadId, driver: string) {
      const providerThreadId = `provider-thread:${id}:native-quokka`;
      yield* insert("orchestration_v2_projection_provider_threads", {
        provider_thread_id: providerThreadId,
        thread_id: id,
        provider: driver,
        driver,
        provider_instance_id: driver,
        status: "idle",
        updated_at: AT,
        payload_json: JSON.stringify({
          driver,
          providerInstanceId: driver,
          nativeThreadRef: { driver, nativeId: "native-quokka", strength: "strong" },
          createdAt: AT,
          updatedAt: AT,
        }),
      });
      return providerThreadId;
    });
    let count = 0;
    const turn = Effect.fn("test.turn")(function* (
      id: ThreadId,
      attempt: string | null,
      session: string,
      ordinal: number,
      used: Row | ReadonlyArray<Row>,
    ) {
      const reports = Array.isArray(used) ? (used as ReadonlyArray<Row>) : [];
      const turnId = `provider-turn:native-quokka:${(count += 1)}`;
      const payload = {
        id: turnId,
        providerThreadId: session,
        nodeId: "node:quokka",
        runAttemptId: attempt,
        nativeTurnRef: { driver: "codex", nativeId: "native-quokka", strength: "strong" },
        ordinal,
        status: "completed",
        startedAt: AT,
        completedAt: AT,
        model,
        contextBreakdown: { mcpServers: [{ name: "quokka server" }] },
      };
      yield* insert("orchestration_v2_projection_provider_turns", {
        provider_turn_id: turnId,
        thread_id: id,
        provider_thread_id: session,
        node_id: "node:quokka",
        run_attempt_id: attempt,
        ordinal,
        status: "completed",
        completed_at: AT,
        payload_json: JSON.stringify({
          ...payload,
          ...(reports.length > 0 ? {} : { turnTokenUsage: used }),
        }),
      });
      for (const [index, report] of reports.entries())
        yield* insert("orchestration_events", {
          event_id: `${turnId}:${index}`,
          aggregate_kind: "thread",
          stream_id: id,
          stream_version: count * 100 + index,
          event_type: "provider-turn.updated",
          occurred_at: AT,
          actor_kind: "server",
          payload_json: JSON.stringify({
            ...payload,
            tokenUsage: { usedTokens: 1, updatedAt: AT, ...report },
          }),
          metadata_json: "{}",
          application_event_version: 2,
        });
    });
    const run = Effect.fn("test.run")(function* (
      id: string,
      ordinal: number,
      userMessageId: string,
      reason: string,
      more: Row = {},
    ) {
      yield* insert("orchestration_v2_projection_runs", {
        run_id: id,
        thread_id: lead,
        ordinal,
        provider: "claudeAgent",
        status: "completed",
        requested_at: AT,
        payload_json: JSON.stringify({
          id,
          threadId: lead,
          ordinal,
          providerInstanceId: "claudeAgent",
          modelSelection: { instanceId: "claudeAgent", model },
          userMessageId,
          status: "completed",
          requestedAt: AT,
          startedAt: AT,
          completedAt: AT,
          ...more,
        }),
      });
      yield* insert("orchestration_v2_projection_run_attempts", {
        attempt_id: `attempt:${id}`,
        thread_id: lead,
        run_id: id,
        attempt_ordinal: 1,
        root_node_id: "node:quokka",
        provider: "claudeAgent",
        provider_thread_id: "native-quokka",
        status: "completed",
        payload_json: JSON.stringify({
          id: `attempt:${id}`,
          runId: id,
          attemptOrdinal: 1,
          nativeThreadId: "native-quokka",
          providerInstanceId: "claudeAgent",
          reason,
          status: "completed",
          startedAt: AT,
          completedAt: AT,
        }),
      });
      return `attempt:${id}`;
    });
    const subagent = (
      id: string,
      origin: string,
      child: string | null,
      model: string,
      owner = lead,
    ) =>
      insert("orchestration_v2_projection_subagents", {
        subagent_id: id,
        thread_id: owner,
        run_id: owner === lead ? first : null,
        parent_node_id: "node:quokka",
        provider: "claudeAgent",
        child_thread_id: child,
        origin,
        status: "completed",
        updated_at: AT,
        payload_json: JSON.stringify({
          id,
          threadId: owner,
          runId: owner === lead ? first : null,
          origin,
          createdBy: "agent",
          driver: "claudeAgent",
          providerInstanceId: "claudeAgent",
          childThreadId: child,
          prompt: "quokka, look",
          title: "quokka",
          model,
          status: "completed",
          result: "quokka found",
          startedAt: AT,
          completedAt: AT,
          updatedAt: AT,
        }),
      });
    const totals = (input: number, output: number, more: Row = {}) => ({
      usageScope: "main_agent",
      usageStatus: "complete",
      hasSubagents: false,
      inputTokens: input,
      outputTokens: output,
      ...more,
    });

    yield* message("m1", first, { createdBy: "agent", scheduledTaskId: task });
    const attempt = yield* run(first, 1, "m1", "initial");
    const claude = yield* session(lead, "claudeAgent");
    // The second turn states all that its session had used before, which only the first one shows.
    const other = { inputTokens: 900, outputTokens: 90 };
    yield* turn(
      lead,
      attempt,
      claude,
      1,
      totals(900, 90, { otherUsage: { inputTokens: 0, outputTokens: 0 } }),
    );
    yield* turn(lead, attempt, claude, 2, totals(300, 30, { otherUsage: other }));
    // A restart cut this one off, so only its reports say what it used.
    yield* turn(lead, attempt, claude, 3, [
      { inputTokens: 500, outputTokens: 5 },
      { inputTokens: 500, outputTokens: 50, cachedInputTokens: 400 },
      // One request, whose input a later report corrects.
      { inputTokens: 700, outputTokens: 7, promptCacheExpiresAt: "2026-06-10T12:05:00.000Z" },
      { inputTokens: 710, outputTokens: 8, promptCacheExpiresAt: "2026-06-10T12:05:00.000Z" },
    ]);
    yield* subagent("native-quokka:task", "provider_native", null, "claude-sonnet-5-6");
    yield* subagent("node:task", "app_owned", helper, model);
    const codex = yield* session(helper, "codex");
    yield* turn(helper, null, codex, 1, totals(4_000, 400));
    // The agent wrote again, and a person's message restarted that turn. It gets no new budget.
    yield* message("m2", "run:second", { createdBy: "agent", senderThreadId: lead });
    yield* message("m3", "run:second", { createdBy: "user" });
    yield* insert("orchestration_v2_projection_turn_items", {
      turn_item_id: "item:m3",
      thread_id: lead,
      run_id: "run:second",
      ordinal: 99,
      type: "user_message",
      status: "completed",
      updated_at: AT,
      payload_json: '{"messageId":"m3","inputIntent":"steer"}',
    });
    const second = yield* run("run:second", 2, "m3", "steering_restart");
    yield* turn(lead, second, claude, 4, totals(20, 2));
    yield* message("m4", "run:third", { createdBy: "agent", senderThreadId: lead });
    yield* run("run:third", 3, "m4", "initial");

    const numbers = Effect.gen(function* () {
      const scope = yield* AutomationLimits.automationForThread(lead);
      assert.equal(scope?.runId, first);
      assert.equal((yield* AutomationLimits.automationForThread(helper))?.runId, first);
      const spent = yield* AutomationLimits.storedSpend(scope!, first, Number.MAX_SAFE_INTEGER);
      return {
        spent: [...spent.values()].toSorted((a, b) =>
          JSON.stringify(a).localeCompare(JSON.stringify(b)),
        ),
        run: yield* RunHistory.runUsage(lead, first),
        recent: yield* RunHistory.countRecentRuns(task, "2026-06-10T11:00:00.000Z"),
        models: yield* RunHistory.delegatedModels(task),
        plain: yield* readThreadCost(ThreadId.make("plain")),
        app: yield* readAppSpend({
          sinceDay: UsageDay.make("2026-06-10"),
          untilDay: UsageDay.make("2026-06-10"),
          timeZone: "UTC",
        }),
      };
    }).pipe(
      Effect.provide(
        Layer.mock(UsageService.UsageService)({
          priceRecords: (records) =>
            Effect.succeed(
              records.reduce(
                (sum, { model, totals }) =>
                  sum + totals.outputTokens * (model.includes("sonnet") ? 1000 : 1),
                0,
              ),
            ),
        }),
      ),
    );
    // A person's own thread. Its price goes by the model that the provider's helper ran on.
    const plain = yield* thread("plain", "quokka");
    for (const table of Object.keys(SPEND_ROWS))
      yield* sql`DELETE FROM ${sql(table)} WHERE thread_id = ${plain}`;
    const own = yield* session(plain, "claudeAgent");
    yield* turn(
      plain,
      null,
      own,
      1,
      totals(50, 5, { otherUsage: { inputTokens: 70, outputTokens: 7 }, otherUsageIsOwn: true }),
    );
    yield* subagent("native-quokka:own", "provider_native", null, "claude-sonnet-5-6", plain);
    const before = yield* numbers;
    assert.lengthOf(before.spent, 5);
    assert.equal(before.plain.instances[0]?.otherCostUsdEstimate, 7000);
    assert.equal(before.recent, 2);
    assert.lengthOf(before.app.days, 2);

    // While a fork shows the first run, only the later ones go.
    const fork = yield* thread("fork", "numbat", { forkOf: lead });
    for (const id of [lead, helper, plain]) yield* deleteForGood(id);
    const eraser = yield* ThreadEraser.make(Effect.void);
    assert.deepEqual(yield* eraser.look, {
      ...nothing,
      erased: [helper, plain],
      shownByForks: [lead],
    });
    assert.deepEqual(yield* numbers, before);
    yield* deleteForGood(fork);
    // The app is closed after every single step, and each start goes on from there.
    let starts = 0;
    for (let left = 2; left > 0; starts += 1) {
      const closed = yield* ThreadEraser.make(Effect.die("closed"));
      yield* closed.look.pipe(Effect.exit);
      const [row] = yield* sql<{ readonly left: number }>`
        SELECT COUNT(*) AS left FROM orchestration_v2_projection_threads
        WHERE json_extract(payload_json, '$.eraseRequestedAt') IS NOT NULL
          AND json_extract(payload_json, '$.erasedAt') IS NULL`;
      left = row!.left;
      assert.isBelow(starts, 400);
    }
    assert.isAbove(starts, 20);
    yield* eraser.forget("person");
    assert.deepEqual(yield* numbers, before);
    assert.isFalse(yield* isInTheFile("quokka"));
    for (const [table, schema] of Object.entries(SPEND_ROWS)) {
      const rows = yield* sql<{ readonly payload_json: string }>`
        SELECT payload_json FROM ${sql(table)} WHERE thread_id <> ${fork}`;
      assert.isAbove(rows.length, 0, table);
      const decodeStored = Schema.decodeUnknownEffect(
        Schema.toCodecJson(schema as unknown as Schema.Codec<unknown, unknown>),
      );
      for (const { payload_json } of rows) yield* decodeStored(JSON.parse(payload_json));
    }
  }).pipe(Effect.provide(layerTest)),
);

it.effect("stops deleting as soon as the mark is gone", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const { thread } = yield* makeThreads;
    const kept = yield* thread("kept", "quokka", { deleted: true, marked: true });
    yield* sql`CREATE TRIGGER unmark AFTER DELETE ON orchestration_v2_projection_messages
      BEGIN
        UPDATE orchestration_v2_projection_threads
        SET payload_json = json_remove(payload_json, '$.eraseRequestedAt');
      END`;
    const eraser = yield* ThreadEraser.make(Effect.void);
    yield* eraser.look;
    const left = Map.groupBy(yield* rowsOf(kept), ([table]) => table);
    assert.lengthOf(left.get("orchestration_v2_projection_turn_items")!, 2);
    assert.lengthOf(left.get("message_bookmarks")!, 2);
    assert.include(left.get("orchestration_v2_projection_threads")![0]![1], "quokka title");
  }).pipe(Effect.provide(layerTest)),
);

it.effect("knows whether a fork stays when threads are deleted", () =>
  Effect.gen(function* () {
    const { thread, insert } = yield* makeThreads;
    const source = yield* thread("source", "quokka");
    const other = yield* thread("other", "numbat");
    const fork = yield* thread("fork", "numbat", { forkOf: source });
    yield* thread("side-chat", "numbat", { forkOf: other, lineage: { sideChat: true } });
    const staysFor = (ids: ReadonlyArray<ThreadId>) =>
      Effect.map(askAbout(ids), ({ hasForks }) => hasForks);
    assert.isTrue(yield* staysFor([source]));
    assert.isTrue(yield* staysFor([other, source]));
    // It goes along.
    assert.isFalse(yield* staysFor([source, fork]));
    assert.isFalse(yield* staysFor([other]));
    // A fork of the side chat stays, and so does a copy that waits for its first turn.
    const ofSideChat = yield* thread("of-side-chat", "numbat", {
      forkOf: ThreadId.make("side-chat"),
    });
    assert.isTrue(yield* staysFor([other]));
    yield* deleteForGood(ofSideChat);
    assert.isFalse(yield* staysFor([other]));
    yield* insert("orchestration_v2_projection_context_transfers", {
      context_transfer_id: "waiting",
      source_thread_id: other,
      target_thread_id: fork,
      type: "fork",
      status: "pending",
      updated_at: AT,
      payload_json: "{}",
    });
    assert.isTrue(yield* staysFor([other]));
    assert.isFalse(yield* staysFor([]));
    yield* deleteForGood(fork);
    assert.isFalse(yield* staysFor([source]));
  }).pipe(Effect.provide(layerTest)),
);
