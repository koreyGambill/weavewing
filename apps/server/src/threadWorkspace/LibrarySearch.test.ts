// @effect-diagnostics-next-line nodeBuiltinImport:off -- The fixture uses the persisted workspace filename hash.
import * as NodeCrypto from "node:crypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { type LibrarySearchInput } from "@weave/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import { withPageTitle } from "../htmlRender/pageText.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as LibrarySearch from "./LibrarySearch.ts";
import * as LinkIndex from "./LinkIndex.ts";

const layerTest = LibrarySearch.layer.pipe(
  Layer.provideMerge(LinkIndex.layer),
  Layer.provideMerge(SqlitePersistence.layerMemory),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "weave-library-" })),
  Layer.provideMerge(NodeServices.layer),
);

const iso = (minute: number) => `2026-11-02T10:${String(minute).padStart(2, "0")}:00.000Z`;
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const addThread = Effect.fnUntraced(function* (
  id: string,
  options: {
    readonly deleted?: boolean;
    readonly subagent?: boolean;
    readonly glyphSeed?: number;
  } = {},
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT OR IGNORE INTO projection_projects ${sql.insert({
    project_id: "project",
    title: "Project",
    workspace_root: "/work/project",
    scripts_json: "[]",
    created_at: iso(0),
    updated_at: iso(0),
  })}`;
  yield* sql`INSERT INTO orchestration_v2_projection_threads ${sql.insert({
    thread_id: id,
    project_id: "project",
    title: `Title of ${id}`,
    default_provider: "codex",
    runtime_mode: "full-access",
    interaction_mode: "default",
    created_at: iso(0),
    updated_at: iso(0),
    deleted_at: options.deleted ? iso(1) : null,
    payload_json: JSON.stringify({
      glyphSeed: options.glyphSeed,
      lineage: { relationshipToParent: options.subagent ? "subagent" : null },
    }),
  })}`;
});

const addMention = Effect.fnUntraced(function* (
  threadId: string,
  kind: string,
  target: string,
  minute: number,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO link_mentions ${sql.insert({
    message_id: `${threadId}:${minute}`,
    thread_id: threadId,
    role: "assistant",
    ordinal: 0,
    kind,
    target,
    link_key: `${kind}:${target}`,
    occurred_at: iso(minute),
  })}`;
});

const addArtifact = Effect.fnUntraced(function* (
  threadId: string,
  id: string,
  title: string,
  content: string,
  minute: number,
) {
  const fs = yield* FileSystem.FileSystem;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const name = NodeCrypto.createHash("sha256").update(threadId).digest("hex");
  yield* fs.makeDirectory(`${stateDir}/thread-workspaces`, { recursive: true });
  yield* fs.writeFileString(
    `${stateDir}/thread-workspaces/${name}.json`,
    JSON.stringify({
      formatVersion: 3,
      workspace: {
        threadId,
        artifacts: [
          {
            id,
            versions: [
              { version: 1, title: "First draft", content: "old", createdAt: iso(0) },
              { version: 2, title, content, createdAt: iso(minute) },
            ],
          },
        ],
      },
    }),
  );
});

const addPage = Effect.fnUntraced(function* (attachmentId: string, html: string, minute: number) {
  const fs = yield* FileSystem.FileSystem;
  const { attachmentsDir } = yield* ServerConfig.ServerConfig;
  yield* fs.makeDirectory(attachmentsDir, { recursive: true });
  const file = `${attachmentsDir}/${attachmentId}.html`;
  yield* fs.writeFileString(file, html);
  const at = Date.parse(iso(minute)) / 1000;
  yield* fs.utimes(file, at, at);
});

const search = (input: LibrarySearchInput = {}) =>
  Effect.flatMap(LibrarySearch.LibrarySearch, (library) => library.search(input));
const titles = (input: LibrarySearchInput = {}) =>
  Effect.map(search(input), ({ entries }) => entries.map(({ kind, title }) => `${kind} ${title}`));

const seed = Effect.gen(function* () {
  yield* addThread("alpha", { glyphSeed: 7 });
  yield* addThread("beta");
  yield* addThread("gone", { deleted: true });
  yield* addArtifact("alpha", "plan", "Rollout plan", "Ship the **billing** change", 5);
  yield* addArtifact("gone", "secret", "Deleted plan", "billing", 6);
  yield* addPage(
    `beta-${uuid(1)}-html`,
    withPageTitle("<!doctype html><p>Costs</p>", "Cost & time"),
    7,
  );
  yield* addPage(`beta-${uuid(2)}-html`, "<style>p{}</style><h2>Older &amp; untitled</h2>", 2);
  yield* addPage(`gone-${uuid(3)}-html`, "<h1>Deleted page</h1>", 8);
  yield* addMention("alpha", "file", "shots/billing.PNG", 6);
  yield* addMention("alpha", "file", "src/billing.ts", 4);
  yield* addMention("beta", "web", "https://example.com/billing", 3);
  yield* addMention("gone", "web", "https://example.com/deleted", 9);
});

describe("LibrarySearch", () => {
  it.effect("lists every kind from every readable thread, newest first", () =>
    Effect.gen(function* () {
      yield* seed;
      const { entries, nextCursor } = yield* search();
      assert.deepEqual(
        entries.map((entry) => [entry.kind, entry.title, entry.threadId, entry.at]),
        [
          ["page", "Cost & time", "beta", iso(7)],
          ["picture", "billing.PNG", "alpha", iso(6)],
          ["artifact", "Rollout plan", "alpha", iso(5)],
          ["file", "src/billing.ts", "alpha", iso(4)],
          ["link", "example.com/billing", "beta", iso(3)],
          ["page", "Older & untitled", "beta", iso(2)],
        ],
      );
      assert.isNull(nextCursor);
      assert.equal(entries[2]?.glyphSeed, 7);
      assert.equal(entries[2]?.threadTitle, "Title of alpha");
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect(
    "finds a document by its text, a page by its thread, and keeps to the kinds asked for",
    () =>
      Effect.gen(function* () {
        yield* seed;
        assert.deepEqual(yield* titles({ query: "BILLING" }), [
          "picture billing.PNG",
          "artifact Rollout plan",
          "file src/billing.ts",
          "link example.com/billing",
        ]);
        assert.deepEqual(yield* titles({ query: "time beta" }), ["page Cost & time"]);
        assert.deepEqual(yield* titles({ kinds: ["picture"] }), ["picture billing.PNG"]);
        assert.deepEqual(yield* titles({ kinds: ["file", "artifact"] }), [
          "artifact Rollout plan",
          "file src/billing.ts",
        ]);
        // An older version's text no longer finds it.
        assert.deepEqual(yield* titles({ query: "first draft" }), []);
      }).pipe(Effect.provide(layerTest)),
  );

  it.effect("pages through both sources without a gap or a repeat, at any page size", () =>
    Effect.gen(function* () {
      yield* addThread("alpha");
      for (let n = 0; n < 12; n += 1) {
        yield* addMention("alpha", "file", `src/${n}.ts`, 2 * n);
        // Every third page shares its time with a file.
        yield* addPage(
          `alpha-${uuid(n)}-html`,
          `<h1>Page ${n}</h1>`,
          2 * n + (n % 3 === 0 ? 0 : 1),
        );
      }
      const whole = (yield* search({ limit: 100 })).entries.map((entry) => entry.key);
      assert.equal(whole.length, 24);
      for (const limit of [1, 2, 5, 7]) {
        const keys: string[] = [];
        let cursor: string | null = null;
        do {
          const page: Effect.Success<ReturnType<typeof search>> = yield* search({
            limit,
            ...(cursor === null ? {} : { cursor }),
          });
          keys.push(...page.entries.map((entry) => entry.key));
          cursor = page.nextCursor;
        } while (cursor !== null);
        assert.deepEqual(keys, whole);
      }
      const { nextCursor } = yield* search({ limit: 1 });
      const error = yield* Effect.flip(search({ query: "other", cursor: nextCursor! }));
      assert.equal(error.reason, "invalid-cursor");
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("lists a file once, at its newest visible mention, on whichever page that is", () =>
    Effect.gen(function* () {
      yield* addThread("alpha");
      yield* addThread("helper", { subagent: true });
      yield* addMention("alpha", "file", "src/often.ts", 9);
      for (const minute of [8, 6, 4]) yield* addMention("alpha", "file", "src/often.ts", minute);
      yield* addMention("alpha", "file", "src/five.ts", 5);
      yield* addMention("alpha", "file", "src/three.ts", 3);
      // A helper's mention neither lists a file nor moves it up.
      yield* addMention("helper", "file", "src/three.ts", 10);
      yield* addMention("helper", "file", "src/hidden.ts", 7);
      const pages: string[][] = [];
      let cursor: string | undefined;
      do {
        const page: Effect.Success<ReturnType<typeof search>> = yield* search({
          limit: 1,
          ...(cursor === undefined ? {} : { cursor }),
        });
        pages.push(page.entries.map(({ title, at }) => `${title} ${at}`));
        cursor = page.nextCursor ?? undefined;
        // Something newer never shifts a list already begun.
        if (pages.length === 1) yield* addMention("alpha", "file", "src/five.ts", 11);
      } while (cursor !== undefined);
      assert.deepEqual(pages, [
        [`src/often.ts ${iso(9)}`],
        [`src/five.ts ${iso(5)}`],
        [`src/three.ts ${iso(3)}`],
      ]);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("sees a new version of a document it already read", () =>
    Effect.gen(function* () {
      yield* addThread("alpha");
      yield* addArtifact("alpha", "plan", "Rollout plan", "one", 5);
      assert.deepEqual(yield* titles(), ["artifact Rollout plan"]);
      yield* addArtifact("alpha", "plan", "Final rollout plan", "two", 6);
      assert.deepEqual(yield* titles(), ["artifact Final rollout plan"]);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect(
    "reads a page again that was still being written, and leaves out a broken document",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const { stateDir } = yield* ServerConfig.ServerConfig;
        yield* addThread("alpha");
        yield* addPage(`alpha-${uuid(1)}-html`, "<h1>Half", 2);
        yield* fs.makeDirectory(`${stateDir}/thread-workspaces`, { recursive: true });
        yield* fs.writeFileString(`${stateDir}/thread-workspaces/${"0".repeat(64)}.json`, "{");
        assert.deepEqual(yield* titles(), ["page Half"]);
        yield* addPage(`alpha-${uuid(1)}-html`, "<h1>Half a page more</h1>", 3);
        assert.deepEqual(yield* titles(), ["page Half a page more"]);
      }).pipe(Effect.provide(layerTest)),
  );

  it.effect("answers with what it has while files are still being read, and says so", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const reading = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      yield* (yield* LinkIndex.LinkIndex).catchUp;
      yield* addThread("alpha");
      yield* addMention("alpha", "file", "src/billing.ts", 4);
      yield* addPage(`alpha-${uuid(1)}-html`, "<h1>Costs</h1>", 7);
      const slowFiles = Layer.succeed(FileSystem.FileSystem, {
        ...fs,
        readFileString: (path, encoding) =>
          Deferred.succeed(reading, undefined).pipe(
            Effect.andThen(Deferred.await(release)),
            Effect.andThen(fs.readFileString(path, encoding)),
          ),
      });
      yield* Effect.gen(function* () {
        const first = yield* Effect.forkChild(search());
        yield* Deferred.await(reading);
        yield* TestClock.adjust("150 millis");
        const early = yield* Fiber.join(first);
        assert.deepEqual(
          early.entries.map(({ title }) => title),
          ["src/billing.ts"],
        );
        assert.isTrue(early.looking);
        yield* Deferred.succeed(release, undefined);
        const whole = yield* search();
        assert.deepEqual(
          whole.entries.map(({ title }) => title),
          ["Costs", "src/billing.ts"],
        );
        assert.isFalse(whole.looking);
      }).pipe(
        Effect.provide(
          Layer.fresh(LibrarySearch.layer).pipe(
            Layer.provide(LinkIndex.layer),
            Layer.provide(slowFiles),
          ),
        ),
      );
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("says it is not finished when a later reading is still under way, then finishes", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const slow = { on: false };
      const reading = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      let listings = 0;
      yield* (yield* LinkIndex.LinkIndex).catchUp;
      yield* addThread("alpha");
      yield* addPage(`alpha-${uuid(1)}-html`, "<h1>Costs</h1>", 3);
      const files = Layer.succeed(FileSystem.FileSystem, {
        ...fs,
        readDirectory: (path, options) =>
          Effect.suspend(() => {
            listings += 1;
            return fs.readDirectory(path, options);
          }),
        readFileString: (path, encoding) =>
          (slow.on
            ? Deferred.succeed(reading, undefined).pipe(Effect.andThen(Deferred.await(release)))
            : Effect.void
          ).pipe(Effect.andThen(fs.readFileString(path, encoding))),
      });
      yield* Effect.gen(function* () {
        assert.isFalse((yield* search()).looking);
        slow.on = true;
        yield* addPage(`alpha-${uuid(2)}-html`, "<h1>Newer costs</h1>", 7);
        const early = yield* Effect.forkChild(search());
        yield* Deferred.await(reading);
        yield* TestClock.adjust("150 millis");
        const partial = yield* Fiber.join(early);
        assert.deepEqual(
          partial.entries.map(({ title }) => title),
          ["Costs"],
        );
        assert.isTrue(partial.looking);
        yield* Deferred.succeed(release, undefined);
        const whole = yield* search();
        assert.deepEqual(
          whole.entries.map(({ title }) => title),
          ["Newer costs", "Costs"],
        );
        assert.isFalse(whole.looking);
        // Asking again took the reading that had just finished, so slow disks reach an end, too.
        const before = listings;
        yield* search();
        assert.equal(listings, before);
        yield* TestClock.adjust("2 seconds");
        yield* search();
        assert.isAbove(listings, before);
      }).pipe(
        Effect.provide(
          Layer.fresh(LibrarySearch.layer).pipe(
            Layer.provide(LinkIndex.layer),
            Layer.provide(files),
          ),
        ),
      );
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("looks back a limited way per request and goes on where it stopped", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* addThread("alpha");
      // One old match under 45,000 newer mentions, which nine queries of 5,000 walk back over.
      yield* addMention("alpha", "file", "src/rare-old.ts", 1);
      yield* sql`
        WITH RECURSIVE counter(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM counter WHERE n < 45000)
        INSERT INTO link_mentions
          (message_id, thread_id, role, ordinal, kind, target, link_key, occurred_at)
        SELECT 'filler:' || n, 'alpha', 'assistant', 0, 'file', 'src/' || n || '.ts',
          'file:src/' || n || '.ts', ${iso(5)}
        FROM counter
      `;
      yield* addMention("alpha", "file", "src/rare-new.ts", 9);
      yield* addPage(`alpha-${uuid(1)}-html`, "<h1>Rare page, new</h1>", 7);
      yield* addPage(`alpha-${uuid(2)}-html`, "<h1>Rare page, old</h1>", 3);
      const pages: string[][] = [];
      let cursor: string | null = null;
      do {
        const page: Effect.Success<ReturnType<typeof search>> = yield* search({
          query: "rare",
          ...(cursor === null ? {} : { cursor }),
        });
        pages.push(page.entries.map(({ title }) => title));
        // Whoever merges several computers must know what this one can still add.
        assert.equal(page.reached, page.nextCursor === null ? null : iso(5));
        cursor = page.nextCursor;
      } while (cursor !== null);
      assert.deepEqual(pages, [
        ["src/rare-new.ts", "Rare page, new"],
        [],
        ["Rare page, old", "src/rare-old.ts"],
      ]);
    }).pipe(Effect.provide(layerTest)),
  );
});
