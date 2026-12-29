// @effect-diagnostics-next-line nodeBuiltinImport:off -- The fixture uses the persisted workspace filename hash.
import * as NodeCrypto from "node:crypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { type LibrarySearchInput, ThreadId } from "@weave/contracts";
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
    readonly pullRequests?: ReadonlyArray<unknown>;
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
      pullRequests: options.pullRequests,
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
  yield* sql`UPDATE link_index_state SET version = ${LinkIndex.EXTRACTOR_VERSION}, backfill_after = NULL`;
  yield* sql`INSERT INTO link_mentions ${sql.insert({
    message_id: `${threadId}:${minute}`,
    thread_id: threadId,
    role: "assistant",
    ordinal: 0,
    kind,
    target,
    link_key: `${kind === "file" || kind === "ticket" ? kind : "url"}:${target}`,
    occurred_at: iso(minute),
  })}`;
});

const addArtifact = Effect.fnUntraced(function* (
  threadId: string,
  id: string,
  title: string,
  content: string,
  minute: number,
  latest: Record<string, unknown> = {},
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
              { version: 2, title, content, createdAt: iso(minute), ...latest },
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

type SearchPage = Effect.Success<ReturnType<typeof search>>;

/** Every page of a search, asked for one after the other. */
const pagesOf = Effect.fnUntraced(function* (input: LibrarySearchInput = {}) {
  const pages: SearchPage[] = [];
  let cursor: string | null = null;
  do {
    const page: SearchPage = yield* search({ ...input, ...(cursor === null ? {} : { cursor }) });
    pages.push(page);
    assert.notEqual(page.nextCursor, cursor ?? "");
    cursor = page.nextCursor;
  } while (cursor !== null);
  return pages;
});

/** What a client is left with: the first, newest entry of each key. */
const merged = (pages: ReadonlyArray<SearchPage>) => {
  const newest = new Map<string, string>();
  for (const { key, at } of pages.flatMap(({ entries }) => entries))
    if (!newest.has(key)) newest.set(key, `${at} ${key}`);
  return [...newest.values()];
};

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
  it.effect("keeps old addresses out while the index is being replaced", () =>
    Effect.gen(function* () {
      yield* addThread("alpha");
      yield* addPage(`alpha-${uuid(1)}-html`, "<h1>Plan</h1>", 1);
      yield* addMention("alpha", "web", "https://example.com/picture.png?token=fake", 2);
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE link_index_state SET version = 2`;
      const { entries, looking } = yield* search();
      assert.isTrue(looking);
      assert.deepEqual(
        entries.map(({ title }) => title),
        ["Plan"],
      );
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("returns an uploaded picture by attachment id, without a signed address", () =>
    Effect.gen(function* () {
      yield* addThread("alpha");
      const id = `alpha-${uuid(1)}-png`;
      yield* addMention("alpha", LinkIndex.ATTACHED_PICTURE_KIND, id, 1);
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE link_mentions SET label = 'Uploaded reference.png' WHERE target = ${id}`;
      const { entries } = yield* search({ kinds: ["picture"], query: "reference" });
      assert.deepEqual(
        entries.map(({ title, target, attachmentId }) => ({ title, target, attachmentId })),
        [{ title: "Uploaded reference.png", target: undefined, attachmentId: id }],
      );
      assert.deepEqual(yield* titles({ kinds: ["file", "link"] }), []);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("finds pictures and links by the names in their messages", () =>
    Effect.gen(function* () {
      yield* seed;
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE link_mentions SET label = 'Payment overview' WHERE target = 'shots/billing.PNG'`;
      const pictures = yield* search({ kinds: ["picture"], query: "payment overview" });
      assert.deepEqual(
        pictures.entries.map(({ title, target }) => [title, target]),
        [["Payment overview", "shots/billing.PNG"]],
      );
      yield* sql`UPDATE link_mentions SET label = 'Payment handbook' WHERE target = 'https://example.com/billing'`;
      const links = yield* search({ kinds: ["link"], query: "payment handbook" });
      assert.deepEqual(
        links.entries.map(({ title, target }) => [title, target]),
        [["Payment handbook", "https://example.com/billing"]],
      );
    }).pipe(Effect.provide(layerTest)),
  );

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
      const whole = merged([yield* search({ limit: 100 })]);
      assert.equal(whole.length, 24);
      for (const limit of [1, 2, 5, 7]) assert.deepEqual(merged(yield* pagesOf({ limit })), whole);
      const error = yield* Effect.flip(search({ cursor: "nonsense" }));
      assert.equal(error.reason, "invalid-cursor");
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("goes on past a page that ends with several documents of the same time", () =>
    Effect.gen(function* () {
      yield* addThread("beta");
      for (const [n, minute] of [3, 3, 2, 1].entries())
        yield* addPage(`beta-${uuid(n)}-html`, `<h1>Page ${n}</h1>`, minute);
      const pages = yield* pagesOf({ kinds: ["page"], limit: 1 });
      assert.deepEqual(
        pages.map(({ entries }) => entries.map(({ title }) => title).toSorted()),
        [["Page 0", "Page 1"], ["Page 2"], ["Page 3"]],
      );
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("finds what a plain full search finds, however few mentions a request looks at", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE link_index_state SET version = ${LinkIndex.EXTRACTOR_VERSION}, backfill_after = NULL`;
      yield* addThread("alpha");
      yield* addThread("beta");
      yield* addThread("helper", { subagent: true });
      yield* addThread("gone", { deleted: true });
      // A fixed sequence, so a failure repeats.
      let state = 7;
      const random = (below: number) => {
        state = (state * 48_271) % 2_147_483_647;
        return state % below;
      };
      const mentions = Array.from({ length: 300 }, (_, n) => {
        const name = random(40);
        return {
          id: n + 1,
          thread: ["alpha", "beta", "helper", "gone"][random(4)]!,
          target: `src/${name % 3 === 0 ? "billing" : "other"}-${name}.${name % 2 ? "ts" : "png"}`,
          // Few times, so many mentions share one.
          minute: random(12),
        };
      });
      for (const { id, thread, target, minute } of mentions)
        yield* sql`INSERT INTO link_mentions ${sql.insert({
          mention_id: id,
          message_id: `message-${id}`,
          thread_id: thread,
          role: "assistant",
          ordinal: 0,
          kind: "file",
          target,
          link_key: `file:${target}`,
          occurred_at: iso(minute),
        })}`;
      const pages = Array.from({ length: 15 }, (_, n) => ({ id: n, minute: random(12) }));
      for (const { id, minute } of pages)
        yield* addPage(`alpha-${uuid(id)}-html`, `<h1>Billing ${id}</h1>`, minute);

      type Limits = Pick<LibrarySearchInput, "order" | "threadId" | "since" | "until">;
      const plain = (query: string, { order, threadId, since, until }: Limits) => {
        const oldest = order === "oldest";
        const found = [
          // Of one time, pages come before mentions in both directions.
          ...pages.map(({ id, minute }) => ({
            key: `page:alpha-${uuid(id)}-html`,
            thread: "alpha",
            minute,
            order: oldest ? id - 1_000 : 1_000 + id,
          })),
          ...mentions
            .filter(({ target }) => target.includes(query))
            .map(({ id, thread, target, minute }) => ({
              key: `file:${target}`,
              thread,
              minute,
              order: id,
            })),
        ]
          .filter(
            ({ thread, minute }) =>
              (threadId === undefined ? /alpha|beta/.test(thread) : thread === threadId) &&
              (since === undefined || iso(minute) >= since) &&
              (until === undefined || iso(minute) < until),
          )
          .toSorted((left, right) => {
            const later = left.minute - right.minute || left.order - right.order;
            return oldest ? later : -later;
          });
        const keys = new Set<string>();
        return found
          .filter(({ key }) => !keys.has(key) && keys.add(key))
          .map(({ key, minute }) => `${iso(minute)} ${key}`);
      };
      const helper = ThreadId.make("helper");
      const limits: ReadonlyArray<Limits> = [
        {},
        { order: "oldest" },
        { threadId: ThreadId.make("alpha"), since: iso(3), until: iso(9) },
        { threadId: ThreadId.make("alpha"), order: "oldest" },
        // A subagent's own mentions show in a search of its thread.
        { threadId: helper },
      ];
      assert.isAbove(plain("", { threadId: helper }).length, 5);
      for (const limited of limits)
        for (const query of ["", "billing"])
          for (const size of limited === limits[0] ? [1, 2, 7, 64, 299, 300, 5_000] : [7, 5_000])
            for (const limit of limited === limits[0] ? [1, 10, 100] : [1, 10]) {
              const walked = yield* pagesOf({ query, limit, ...limited }).pipe(
                Effect.provideService(LibrarySearch.MentionsPerRequest, size),
              );
              const label = `${query} ${size} ${limit} ${JSON.stringify(limited)}`;
              assert.deepEqual(merged(walked), plain(query, limited), label);
              // Everything before `reached` is there already, which is what merging relies on.
              for (const [index, { reached }] of walked.entries())
                for (const next of walked.slice(index + 1).flatMap(({ entries }) => entries))
                  assert.isTrue(
                    reached !== null &&
                      (limited.order === "oldest" ? next.at >= reached : next.at <= reached),
                    label,
                  );
            }
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("goes on where it was when mentions are added or deleted between two pages", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* addThread("alpha");
      yield* addMention("alpha", "file", "src/often.ts", 9);
      for (const minute of [8, 6]) yield* addMention("alpha", "file", "src/often.ts", minute);
      yield* addMention("alpha", "file", "src/five.ts", 5);
      yield* addMention("alpha", "file", "src/three.ts", 3);
      const first = yield* search({ limit: 1 });
      yield* addMention("alpha", "file", "src/five.ts", 11);
      yield* sql`DELETE FROM link_mentions WHERE occurred_at = ${iso(9)}`;
      const rest: SearchPage[] = [];
      let cursor = first.nextCursor;
      while (cursor !== null) {
        const page: SearchPage = yield* search({ limit: 1, cursor });
        rest.push(page);
        cursor = page.nextCursor;
      }
      assert.deepEqual(merged([first, ...rest]), [
        `${iso(9)} file:src/often.ts`,
        `${iso(5)} file:src/five.ts`,
        `${iso(3)} file:src/three.ts`,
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
      const settled = yield* Deferred.make<void>();
      const listing = { wait: false, started: yield* Deferred.make<void>() };
      yield* (yield* LinkIndex.LinkIndex).catchUp;
      yield* addThread("alpha");
      yield* addPage(`alpha-${uuid(1)}-html`, "<h1>Costs</h1>", 3);
      const files = Layer.succeed(FileSystem.FileSystem, {
        ...fs,
        readDirectory: (path, options) =>
          listing.wait
            ? Deferred.succeed(listing.started, undefined).pipe(Effect.andThen(Effect.never))
            : fs.readDirectory(path, options),
        readFileString: (path, encoding) =>
          (slow.on
            ? Deferred.succeed(reading, undefined).pipe(Effect.andThen(Deferred.await(release)))
            : Effect.void
          ).pipe(
            Effect.andThen(fs.readFileString(path, encoding)),
            Effect.tap(() => (slow.on ? Deferred.succeed(settled, undefined) : Effect.void)),
          ),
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
        // Asked again only an hour later, with a disk as slow as before: the reading that was owed
        // counts, or no answer would ever be finished.
        yield* Deferred.succeed(release, undefined);
        yield* Deferred.await(settled);
        yield* TestClock.adjust("1 hour");
        listing.wait = true;
        const again = yield* Effect.forkChild(search());
        yield* Deferred.await(listing.started);
        yield* TestClock.adjust("150 millis");
        const whole = yield* Fiber.join(again);
        assert.deepEqual(
          whole.entries.map(({ title }) => title),
          ["Newer costs", "Costs"],
        );
        assert.isFalse(whole.looking);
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
      // One old match under 45,000 newer mentions, of which a request looks at 2,000.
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
      const pages = yield* pagesOf({ query: "rare" });
      const found = pages.map(({ entries }) => entries.map(({ title }) => title));
      assert.equal(found.length, 23);
      assert.deepEqual(found[0], ["src/rare-new.ts", "Rare page, new"]);
      assert.deepEqual(found.slice(1, -1).flat(), []);
      assert.deepEqual(found.at(-1), ["Rare page, old", "src/rare-old.ts"]);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("lists a thread's own mentions though another thread mentioned them later", () =>
    Effect.gen(function* () {
      yield* seed;
      yield* addMention("beta", "file", "src/billing.ts", 9);
      const threadId = ThreadId.make("alpha");
      const { entries } = yield* search({ threadId });
      assert.deepEqual(
        entries.map(({ kind, title, at, mentions }) => [kind, title, at, mentions]),
        [
          ["picture", "billing.PNG", iso(6), 1],
          ["artifact", "Rollout plan", iso(5), undefined],
          ["file", "src/billing.ts", iso(4), 1],
        ],
      );
      const everywhere = yield* search({ kinds: ["file"] });
      assert.deepEqual(
        everywhere.entries.map(({ at, mentions }) => [at, mentions]),
        [[iso(9), 2]],
      );
      assert.deepEqual((yield* search({ threadId: ThreadId.make("gone") })).entries, []);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("finds tickets and pull requests, one for all addresses of a pull request", () =>
    Effect.gen(function* () {
      const address = "https://github.com/acme/orders/pull/58";
      yield* addThread("alpha", {
        pullRequests: [
          {
            host: "github.com",
            repository: "acme/orders",
            number: 58,
            url: address,
            source: "agent",
            linkedAt: iso(0),
            snapshot: {
              state: "merged",
              title: "Warn drivers",
              headBranch: "warn-drivers",
              baseBranch: "main",
              isDraft: false,
              updatedAt: null,
              syncedAt: iso(0),
            },
            stack: null,
          },
        ],
      });
      yield* addMention("alpha", "github", address, 1);
      yield* addMention("alpha", "github", `${address}/files#diff-1`, 2);
      yield* addMention("alpha", "github", `${address}):`, 3);
      yield* addMention("alpha", "github", "https://github.com/acme/orders", 4);
      yield* addMention("alpha", "ticket", "OR-97", 5);
      const all = { kinds: ["link", "pull-request", "ticket"], pullRequestsApart: true } as const;
      const { entries } = yield* search(all);
      assert.deepEqual(
        entries.map(({ kind, title, target }) => [kind, title, target]),
        [
          ["ticket", "OR-97", "OR-97"],
          ["link", "github.com/acme/orders", "https://github.com/acme/orders"],
          ["pull-request", "Warn drivers #58", address],
        ],
      );
      assert.deepInclude(entries[2]!.pullRequest, { state: "merged", headBranch: "warn-drivers" });
      assert.deepEqual(yield* titles({ kinds: ["link"], pullRequestsApart: true }), [
        "link github.com/acme/orders",
      ]);
      // A client from before knows neither kind, and keeps pull requests among its links.
      const before = yield* search();
      assert.deepEqual(new Set(before.entries.map(({ kind }) => kind)), new Set(["link"]));
      assert.lengthOf(before.entries, 4);
      const { counts } = yield* LibrarySearch.LibrarySearch;
      assert.deepInclude(yield* counts({}), { link: 1, "pull-request": 1, ticket: 1, file: 0 });
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("counts what each kind lists, in one thread and in all", () =>
    Effect.gen(function* () {
      yield* seed;
      yield* addThread("helper", { subagent: true });
      yield* addMention("helper", "file", "src/helper.ts", 1);
      const { counts } = yield* LibrarySearch.LibrarySearch;
      const listed = Effect.fnUntraced(function* (threadId?: ThreadId) {
        const { entries } = yield* search(threadId === undefined ? {} : { threadId });
        const expected = { artifact: 0, page: 0, picture: 0, file: 0, link: 0 };
        for (const { kind } of entries) if (kind in expected) expected[kind as "file"] += 1;
        return { ...expected, "pull-request": 0, ticket: 0 };
      });
      assert.deepEqual(yield* counts({}), yield* listed());
      for (const id of ["alpha", "beta", "helper", "gone"].map((id) => ThreadId.make(id)))
        assert.deepEqual(yield* counts({ threadId: id }), yield* listed(id), id);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("says how many questions wait in documents, and lists only those documents", () =>
    Effect.gen(function* () {
      yield* seed;
      yield* addThread("asking");
      yield* addArtifact("asking", "plan", "Late orders", "When to warn?", 3, {
        format: "markdown",
        questions: [{ id: "a" }, { id: "b" }, { id: "c" }],
        answers: { a: { submittedAt: iso(4) }, b: { value: "a draft" } },
      });
      const { entries, unanswered } = yield* search({ unanswered: true });
      assert.deepEqual(
        entries.map(({ title, version, format, unansweredQuestions }) => [
          title,
          version,
          format,
          unansweredQuestions,
        ]),
        [["Late orders", 2, "markdown", 2]],
      );
      assert.deepEqual(unanswered, { documents: 1, questions: 2 });
      // Counted whatever is listed, within the thread asked for.
      const links = yield* search({ kinds: ["link"], threadId: ThreadId.make("alpha") });
      assert.deepEqual(links.unanswered, { documents: 0, questions: 0 });
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("refuses a time bound that is no date", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(search({ since: "yesterday" }));
      assert.equal(error.reason, "invalid-date");
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect(
    "adds up the mentions of a pull request, and counts what a thread lists unmentioned",
    () =>
      Effect.gen(function* () {
        const address = "https://github.com/acme/orders/pull/5";
        yield* addThread("alpha");
        yield* addMention("alpha", "github", address, 1);
        yield* addMention("alpha", "github", `${address}/files`, 2);
        yield* addMention("alpha", "github", `${address}8`, 3);
        yield* addMention("alpha", "ticket", "OR-1", 4);
        yield* addMention("alpha", "web", "https://example.com/hours", 5);
        const threadId = ThreadId.make("alpha");
        const { entries } = yield* search({
          threadId,
          kinds: ["pull-request"],
          pullRequestsApart: true,
        });
        assert.deepEqual(
          entries.map(({ target, mentions, linkKeys }) => [target, mentions, linkKeys?.length]),
          [
            [`${address}8`, 1, 1],
            [address, 2, 2],
          ],
        );
        const { counts } = yield* LibrarySearch.LibrarySearch;
        const also = [
          { kind: "pull-request", target: `${address}/` },
          { kind: "pull-request", target: "https://github.com/acme/orders/pull/7" },
          { kind: "ticket", target: "OR-1" },
          { kind: "ticket", target: "OR-2" },
          { kind: "link", target: "https://example.com/hours/" },
        ] as const;
        assert.deepInclude(yield* counts({ threadId, also }), {
          "pull-request": 3,
          ticket: 2,
          link: 1,
        });
        // Without a title from its thread, it is called what the message calls it.
        const sql = yield* SqlClient.SqlClient;
        yield* sql`DELETE FROM link_mentions WHERE target = ${`${address}/files`}`;
        yield* sql`UPDATE link_mentions SET label = 'Lock packed orders' WHERE target = ${address}`;
        yield* sql`UPDATE link_mentions SET label = 'PR #58' WHERE target = ${`${address}8`}`;
        assert.deepEqual(yield* titles({ kinds: ["pull-request"], pullRequestsApart: true }), [
          "pull-request PR #58",
          "pull-request Lock packed orders #5",
        ]);
      }).pipe(Effect.provide(layerTest)),
  );

  it.effect("reads one thread's mentions by their time, without sorting all of them", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      for (const after of [sql``, sql`AND (occurred_at, mention_id) < (${iso(9)}, 5)`]) {
        const plan = yield* sql<{ readonly detail: string }>`
          EXPLAIN QUERY PLAN SELECT * FROM link_mentions
          WHERE EXISTS (SELECT 1 FROM link_index_state WHERE id = 1 AND version = 1)
            AND thread_id = 'alpha' ${after}
          ORDER BY occurred_at DESC, mention_id DESC LIMIT 2000`;
        const steps = plan.map(({ detail }) => detail).join("; ");
        assert.include(steps, "link_mentions_thread_time_idx");
        assert.notInclude(steps, "TEMP B-TREE");
      }
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("knows a pull or merge request by any spelling and page of its address", () =>
    Effect.gen(function* () {
      yield* addThread("alpha");
      const pull = "https://github.com/acme/orders/pull/5";
      yield* addMention("alpha", "github", "https://github.com/Acme/Orders/pull/5/files", 1);
      yield* addMention("alpha", "github", pull, 2);
      yield* addMention("alpha", "github", `${pull}8`, 3);
      const merge = "https://gitlab.com/acme/group/orders/-/merge_requests/12";
      yield* addMention("alpha", "web", `${merge}/diffs`, 4);
      yield* addMention("alpha", "web", merge, 5);
      const threadId = ThreadId.make("alpha");
      for (const scope of [{}, { threadId }]) {
        const { entries } = yield* search({
          ...scope,
          kinds: ["pull-request"],
          pullRequestsApart: true,
        });
        assert.deepEqual(
          entries.map(({ target, mentions, linkKeys }) => [target, mentions, linkKeys?.length]),
          [
            [merge, 2, 2],
            [`${pull}8`, 1, 1],
            [pull, 2, 2],
          ],
        );
      }
      const { counts } = yield* LibrarySearch.LibrarySearch;
      const also = [{ kind: "pull-request", target: `${merge}/commits` }] as const;
      assert.equal((yield* counts({ threadId, also }))["pull-request"], 3);
    }).pipe(Effect.provide(layerTest)),
  );
});
