// @effect-diagnostics nodeBuiltinImport:off
import * as NodeSqlite from "node:sqlite";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { type BackgroundPolicySnapshot, ThreadId } from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as SqlClient from "effect/sql/SqlClient";

import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as ServerConfig from "../config.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import { threadWorkspaceFile } from "../threadWorkspace/ThreadWorkspace.ts";
import * as Orchestrator from "./Orchestrator.ts";
import { readForksThatStay } from "./deletionPreview.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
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
    yield* eraser.forgetInSearch("person");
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
      path.join(logs, "events.gone.log"),
      path.join(logs, "events.gone.log.1"),
      path.join(workspaces, threadWorkspaceFile(alive)),
      path.join(logs, "events.alive.log"),
      path.join(logs, "events.gone-too.log"),
    ];
    yield* fs.makeDirectory(workspaces, { recursive: true });
    yield* fs.makeDirectory(logs, { recursive: true });
    for (const file of files) yield* fs.writeFileString(file, "quokka");
    assert.isTrue(yield* isInTheFile("quokka"));

    const eraser = yield* ThreadEraser.make(Effect.void);
    assert.deepEqual(yield* eraser.look, { ...nothing, erased: [gone] });
    yield* eraser.forgetInSearch("person");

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
      orchestration_v2_projection_threads: 1,
      orchestration_v2_thread_launch_workflows: 2,
      storage_cleanup_removals: 2,
    });
    assert.deepEqual(yield* Effect.forEach(files, (file) => fs.exists(file)), [
      false,
      false,
      false,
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
    yield* eraser.forgetInSearch("person");
    assert.isFalse(yield* isInTheFile("quokka was said"));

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
    assert.isTrue(yield* readForksThatStay(sql)([source]));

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
    const deletions = yield* PubSub.unbounded<{ readonly type: string }>();
    const report = Effect.sync(() => {
      done.push("look");
      return { ...nothing, busy };
    });
    yield* ThreadEraser.start(
      ThreadEraser.ThreadEraser.of({
        look: report,
        tryAgain: report,
        failures: Stream.empty,
        forgetInSearch: (owedBy) =>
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
    yield* eraser.forgetInSearch("person");
    assert.isTrue(yield* isInTheFile("uok"));
    yield* eraser.forgetInSearch("anyone");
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
    assert.isFalse(yield* eraser.forgetInSearch("person"));
    assert.isTrue(yield* isInLog);
    reader.exec("COMMIT");
    reader.close();
    assert.isTrue(yield* eraser.forgetInSearch("person"));
    assert.isFalse(yield* isInLog);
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
    assert.deepEqual([...seen], [500, 300, 100, 0]);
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
    const sql = yield* SqlClient.SqlClient;
    const { thread } = yield* makeThreads;
    const source = yield* thread("source", "quokka");
    const other = yield* thread("other", "numbat");
    const fork = yield* thread("fork", "numbat", { forkOf: source });
    yield* thread("side-chat", "numbat", { forkOf: other, lineage: { sideChat: true } });
    const staysFor = readForksThatStay(sql);
    assert.isTrue(yield* staysFor([source]));
    assert.isTrue(yield* staysFor([other, source]));
    // It goes along.
    assert.isFalse(yield* staysFor([source, fork]));
    assert.isFalse(yield* staysFor([other]));
    assert.isFalse(yield* staysFor([]));
    yield* deleteForGood(fork);
    assert.isFalse(yield* staysFor([source]));
  }).pipe(Effect.provide(layerTest)),
);
