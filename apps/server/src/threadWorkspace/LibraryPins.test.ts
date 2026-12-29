// @effect-diagnostics-next-line nodeBuiltinImport:off -- The fixture uses the persisted workspace filename hash.
import * as NodeCrypto from "node:crypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { type LibraryPinnedThing, ThreadId } from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as LibraryPins from "./LibraryPins.ts";
import * as LibrarySearch from "./LibrarySearch.ts";
import * as LinkIndex from "./LinkIndex.ts";

const layerTest = LibraryPins.layer.pipe(
  Layer.provideMerge(LibrarySearch.layer),
  Layer.provideMerge(LinkIndex.layer),
  Layer.provideMerge(SqlitePersistence.layerMemory),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "weave-pins-" })),
  Layer.provideMerge(NodeServices.layer),
);

const at = "2026-11-02T10:00:00.000Z";
const [alpha, beta] = [ThreadId.make("alpha"), ThreadId.make("beta")];

const addThread = Effect.fnUntraced(function* (id: string, more: Record<string, unknown> = {}) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT OR IGNORE INTO projection_projects ${sql.insert({
    project_id: "project",
    title: "Project",
    workspace_root: "/work/project",
    scripts_json: "[]",
    created_at: at,
    updated_at: at,
  })}`;
  yield* sql`INSERT INTO orchestration_v2_projection_threads ${sql.insert({
    thread_id: id,
    project_id: "project",
    title: `Title of ${id}`,
    default_provider: "codex",
    runtime_mode: "full-access",
    interaction_mode: "default",
    created_at: at,
    updated_at: at,
    deleted_at: null,
    payload_json: JSON.stringify(more),
  })}`;
});
const deleteThread = (id: string) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) =>
      sql`UPDATE orchestration_v2_projection_threads SET deleted_at = ${at} WHERE thread_id = ${id}`,
  );

/** Writes the thread's documents, each with one open question. */
const writeDocuments = Effect.fnUntraced(function* (threadId: string, titles: readonly string[]) {
  const fs = yield* FileSystem.FileSystem;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const name = NodeCrypto.createHash("sha256").update(threadId).digest("hex");
  yield* fs.makeDirectory(`${stateDir}/thread-workspaces`, { recursive: true });
  yield* fs.writeFileString(
    `${stateDir}/thread-workspaces/${name}.json`,
    JSON.stringify({
      workspace: {
        threadId,
        artifacts: titles.map((title) => ({
          id: "plan",
          versions: [
            {
              version: 4,
              title,
              content: "",
              createdAt: at,
              questions: [{ id: "a" }],
              answers: {},
            },
          ],
        })),
      },
    }),
  );
});

const thing = (key: string, more: Partial<LibraryPinnedThing> = {}): LibraryPinnedThing => ({
  key,
  kind: "file",
  title: key,
  at,
  threadId: alpha,
  target: key,
  ...more,
});
const pin = Effect.fnUntraced(function* (what: LibraryPinnedThing, pinnedIn: ThreadId | null) {
  const pins = yield* LibraryPins.LibraryPins;
  yield* pins.update({ _tag: "pin", thing: what, pinnedIn });
  yield* TestClock.adjust("1 second");
});
const listed = Effect.fnUntraced(function* (threadId?: ThreadId) {
  const pins = yield* LibraryPins.LibraryPins;
  return yield* pins.list(threadId === undefined ? {} : { threadId });
});
const names = (threadId?: ThreadId) =>
  Effect.map(listed(threadId), (pins) =>
    pins.map(({ title, pinnedIn }) => `${title} ${pinnedIn ?? "everywhere"}`),
  );

describe("LibraryPins", () => {
  it.effect("lists a thread's pins before those everywhere, the last pinned first", () =>
    Effect.gen(function* () {
      yield* addThread("alpha");
      yield* addThread("beta");
      yield* pin(thing("a.ts"), null);
      yield* pin(thing("b.ts"), alpha);
      yield* pin(thing("c.ts"), null);
      yield* pin(thing("d.ts"), alpha);
      yield* pin(thing("e.ts"), beta);
      assert.deepEqual(yield* names(alpha), [
        "d.ts alpha",
        "b.ts alpha",
        "c.ts everywhere",
        "a.ts everywhere",
      ]);
      assert.deepEqual(yield* names(), ["c.ts everywhere", "a.ts everywhere"]);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("never shows a thing twice, wherever it is pinned next, and unpins it", () =>
    Effect.gen(function* () {
      yield* addThread("alpha");
      yield* addThread("beta");
      const file = thing("a.ts");
      yield* pin(file, alpha);
      yield* pin(file, beta);
      assert.deepEqual(yield* names(alpha), ["a.ts alpha"]);
      yield* pin(file, null);
      assert.deepEqual(yield* names(alpha), ["a.ts everywhere"]);
      assert.deepEqual(yield* names(beta), ["a.ts everywhere"]);
      yield* pin(file, alpha);
      assert.deepEqual(yield* names(alpha), ["a.ts alpha"]);
      assert.deepEqual(yield* names(beta), []);
      const pins = yield* LibraryPins.LibraryPins;
      const [only] = yield* listed(alpha);
      yield* pins.update({ _tag: "unpin", pinId: only!.pinId });
      yield* pins.update({ _tag: "unpin", pinId: only!.pinId });
      assert.deepEqual(yield* names(alpha), []);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("shows a pinned document, thread and pull request as they are now", () =>
    Effect.gen(function* () {
      const address = "https://github.com/acme/orders/pull/58";
      yield* addThread("alpha", {
        glyphSeed: 7,
        pullRequests: [
          {
            host: "github.com",
            repository: "acme/orders",
            number: 58,
            url: address,
            source: "agent",
            linkedAt: at,
            snapshot: {
              state: "merged",
              title: "Warn drivers",
              headBranch: "warn",
              baseBranch: "main",
              isDraft: false,
              updatedAt: null,
              syncedAt: at,
            },
            stack: null,
          },
        ],
      });
      yield* writeDocuments("alpha", ["The newer title"]);
      const document = { kind: "artifact", artifactId: "plan", target: undefined } as const;
      yield* pin(thing("artifact:alpha:plan", { ...document, title: "Old title" }), alpha);
      yield* pin(thing("thread:alpha", { kind: "thread", title: "Old name" }), alpha);
      yield* pin(thing("pr", { kind: "pull-request", target: address, title: "#58" }), alpha);
      const [pullRequest, thread, plan] = yield* listed(alpha);
      assert.deepInclude(plan, {
        title: "The newer title",
        version: 4,
        unansweredQuestions: 1,
        glyphSeed: 7,
      });
      assert.isUndefined(plan!.gone);
      assert.equal(thread!.title, "Title of alpha");
      assert.equal(pullRequest!.title, "Warn drivers #58");
      assert.equal(pullRequest!.pullRequest?.state, "merged");
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("keeps a pin whose thing or thread is gone, and says so", () =>
    Effect.gen(function* () {
      yield* addThread("alpha");
      yield* addThread("beta");
      yield* writeDocuments("alpha", ["Plan"]);
      const plan = { kind: "artifact", artifactId: "plan", threadId: alpha } as const;
      yield* pin(thing("artifact:alpha:plan", { ...plan, title: "Plan" }), null);
      yield* pin(thing("docs/a.md"), null);
      yield* pin(thing("url:a", { kind: "link", target: "https://example.com" }), null);
      yield* pin(thing("here.ts"), alpha);
      yield* writeDocuments("alpha", []);
      const gone = Effect.map(listed(beta), (pins) => pins.map(({ gone }) => gone ?? "here"));
      assert.deepEqual(yield* gone, ["here", "here", "thing"]);
      yield* deleteThread("alpha");
      // An address needs no thread to open.
      assert.deepEqual(yield* gone, ["here", "thread", "thread"]);
      assert.deepEqual(yield* names(alpha), yield* names(beta));
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("refuses to pin in or from a thread that does not exist", () =>
    Effect.gen(function* () {
      yield* addThread("alpha");
      const nowhere = ThreadId.make("nowhere");
      for (const attempt of [
        pin(thing("a.ts"), nowhere),
        pin(thing("a.ts", { threadId: nowhere }), null),
      ])
        assert.equal((yield* Effect.flip(attempt)).reason, "thread-not-found");
      assert.deepEqual(yield* names(alpha), []);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("holds 200 pins in a place and refuses more, but still moves one of them", () =>
    Effect.gen(function* () {
      yield* addThread("alpha");
      yield* addThread("beta");
      yield* Effect.forEach(Array.from({ length: 200 }), (_, n) => pin(thing(`${n}.ts`), alpha));
      const refused = yield* Effect.flip(pin(thing("one more.ts"), alpha));
      assert.equal(refused.reason, "too-many");
      assert.include(refused.message, "200");
      // Each place counts for itself, and a thing already there does not count twice.
      yield* pin(thing("one more.ts"), beta);
      yield* pin(thing("one more.ts"), null);
      yield* pin(thing("0.ts"), alpha);
      assert.lengthOf(yield* listed(alpha), 201);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("reads only the documents that are pinned", () =>
    Effect.gen(function* () {
      const opened: string[] = [];
      const layerCounting = Layer.effect(
        FileSystem.FileSystem,
        Effect.map(FileSystem.FileSystem, (fs) => ({
          ...fs,
          readFileString: (path: string, encoding?: string) => {
            opened.push(path);
            return fs.readFileString(path, encoding);
          },
        })),
      ).pipe(Layer.provide(NodeServices.layer));
      const layer = LibraryPins.layer.pipe(
        Layer.provideMerge(LibrarySearch.layer),
        Layer.provideMerge(LinkIndex.layer),
        Layer.provideMerge(SqlitePersistence.layerMemory),
        Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "weave-pins-" })),
        Layer.provideMerge(layerCounting),
        Layer.provideMerge(NodeServices.layer),
      );
      yield* Effect.gen(function* () {
        yield* addThread("alpha");
        yield* addThread("beta");
        yield* writeDocuments("alpha", ["Plan"]);
        yield* writeDocuments("beta", ["Not pinned"]);
        yield* pin(thing("artifact:alpha:plan", { kind: "artifact", artifactId: "plan" }), null);
        opened.length = 0;
        assert.equal((yield* listed())[0]!.title, "Plan");
        assert.lengthOf(
          opened.filter((path) => path.includes("thread-workspaces")),
          1,
        );
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("does not call a document gone that it could not read", () =>
    Effect.gen(function* () {
      yield* addThread("alpha");
      yield* writeDocuments("alpha", ["Plan"]);
      yield* pin(thing("artifact:alpha:plan", { kind: "artifact", artifactId: "plan" }), null);
      const fs = yield* FileSystem.FileSystem;
      const { stateDir } = yield* ServerConfig.ServerConfig;
      const name = NodeCrypto.createHash("sha256").update("alpha").digest("hex");
      yield* fs.writeFileString(`${stateDir}/thread-workspaces/${name}.json`, "{ broken");
      const [plan] = yield* listed();
      assert.isUndefined(plan!.gone);
    }).pipe(Effect.provide(layerTest)),
  );
});
