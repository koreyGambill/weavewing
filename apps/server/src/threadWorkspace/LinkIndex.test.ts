import { assert, describe, it } from "@effect/vitest";
import {
  ChatAttachmentId,
  EventId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type ApplicationProjectEvent,
  type ApplicationStoredEvent,
  type ChatImageAttachment,
  type LinksSearchInput,
  type OrchestrationV2DomainEvent,
} from "@weave/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Result from "effect/Result";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlError from "effect/sql/SqlError";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import { PersistenceSqlError } from "../persistence/Errors.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as LinkIndex from "./LinkIndex.ts";

const layerTest = Layer.mergeAll(LinkIndex.layer, ProjectionStore.layer, ProjectStore.layer).pipe(
  Layer.provideMerge(SqlitePersistence.layerMemory),
);

const providerInstanceId = ProviderInstanceId.make("codex");
const at = (day: number) => DateTime.makeUnsafe(Date.UTC(2026, 10, day, 12));
const iso = (day: number) => DateTime.formatIso(at(day));

const createProject = (projectId: ProjectId) =>
  Effect.flatMap(ProjectStore.ProjectStoreV2, (projects) =>
    projects.apply({
      sequence: 0,
      eventId: EventId.make(`created:${projectId}`),
      aggregateKind: "project",
      aggregateId: projectId,
      occurredAt: iso(1),
      commandId: null,
      causationEventId: null,
      correlationId: null,
      metadata: {},
      type: "project.created",
      payload: {
        projectId,
        title: projectId,
        workspaceRoot: `/work/${projectId}`,
        defaultModelSelection: null,
        scripts: [],
        createdAt: iso(1),
        updatedAt: iso(1),
      },
    }),
  );

const thread = (
  threadId: ThreadId,
  projectId: ProjectId,
  options: { readonly subagentOf?: ThreadId } = {},
): OrchestrationV2DomainEvent => ({
  id: EventId.make(`created:${threadId}`),
  type: "thread.created",
  threadId,
  providerInstanceId,
  occurredAt: at(1),
  payload: {
    createdBy: "user",
    creationSource: "web",
    id: threadId,
    projectId,
    title: `Title of ${threadId}`,
    providerInstanceId,
    modelSelection: { instanceId: providerInstanceId, model: "gpt-5" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    linkedPullRequest: null,
    branchPullRequest: null,
    activeProviderThreadId: null,
    lineage: options.subagentOf
      ? {
          parentThreadId: options.subagentOf,
          relationshipToParent: "subagent",
          rootThreadId: options.subagentOf,
        }
      : { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
    forkedFrom: null,
    createdAt: at(1),
    updatedAt: at(1),
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
  },
});

const message = (
  threadId: ThreadId,
  id: string,
  text: string,
  day: number,
  options: {
    readonly role?: "user" | "assistant";
    readonly attachments?: ReadonlyArray<ChatImageAttachment>;
    readonly runId?: RunId;
    readonly streaming?: boolean;
    readonly createdBy?: "user" | "agent";
  } = {},
): OrchestrationV2DomainEvent => ({
  id: EventId.make(`message:${id}:${text.length}`),
  type: "message.updated",
  threadId,
  providerInstanceId,
  occurredAt: at(day),
  payload: {
    createdBy: options.createdBy ?? (options.role === "user" ? "user" : "agent"),
    creationSource: options.role === "user" ? "web" : "provider",
    id: MessageId.make(id),
    threadId,
    runId: options.runId ?? null,
    nodeId: null,
    role: options.role ?? "assistant",
    text,
    attachments: options.attachments ?? [],
    streaming: options.streaming ?? false,
    createdAt: at(day),
    updatedAt: at(day),
  },
});

const apply = (events: ReadonlyArray<OrchestrationV2DomainEvent>) =>
  Effect.flatMap(ProjectionStore.ProjectionStoreV2, (projections) =>
    Effect.forEach(events, projections.apply, { discard: true }),
  );

const all = { _tag: "all" } as const;
const search = (input: Partial<LinksSearchInput> = {}) =>
  Effect.flatMap(LinkIndex.LinkIndex, (index) =>
    index.search({ scope: all, order: "newest", ...input }),
  );
const targets = (input: Partial<LinksSearchInput> = {}) =>
  Effect.map(search(input), (result) => result.entries.map((entry) => entry.target));

const projectA = ProjectId.make("project:a");
const projectB = ProjectId.make("project:b");
const threadA = ThreadId.make("thread:a");
const threadB = ThreadId.make("thread:b");

const seed = Effect.gen(function* () {
  yield* createProject(projectA);
  yield* createProject(projectB);
  yield* apply([
    thread(threadA, projectA),
    thread(threadB, projectB),
    message(threadA, "a1", "Spec https://linear.app/acme/issue/A-1 and [main](src/main.ts:3)", 2, {
      role: "user",
    }),
    message(threadA, "a2", "Done: https://github.com/acme/app/pull/7 touching `src/main.ts:9`", 3),
    message(threadA, "a3", "Again https://linear.app/acme/issue/A-1 and [log](/tmp/run.log)", 5),
    message(threadB, "b1", "Other repo [main](src/main.ts) and [log](/tmp/run.log)", 4),
  ]);
});

const threadMoved = (
  threadId: ThreadId,
  projectId: ProjectId,
  worktreePath: string | null,
): OrchestrationV2DomainEvent => {
  const created = thread(threadId, projectId);
  if (created.type !== "thread.created") throw new Error("expected a thread event");
  return {
    ...created,
    id: EventId.make(`moved:${threadId}:${worktreePath}`),
    type: "thread.metadata-updated",
    payload: { ...created.payload, worktreePath },
  };
};

const projectRootMoved = (projectId: ProjectId, workspaceRoot: string) =>
  Effect.gen(function* () {
    const event: ApplicationProjectEvent = {
      sequence: 0,
      eventId: EventId.make(`moved:${projectId}:${workspaceRoot}`),
      aggregateKind: "project",
      aggregateId: projectId,
      occurredAt: iso(6),
      commandId: null,
      causationEventId: null,
      correlationId: null,
      metadata: {},
      type: "project.meta-updated",
      payload: { projectId, workspaceRoot, updatedAt: iso(6) },
    };
    yield* (yield* ProjectStore.ProjectStoreV2).apply(event);
    return event;
  });

const storeFailure = new PersistenceSqlError({ operation: "test" });
const lockTimeout = new SqlError.SqlError({
  reason: new SqlError.LockTimeoutError({ cause: null }),
});

/**
 * Runs the real worker against a scripted application event stream. `passed` waits for the next
 * catch-up attempt to finish; failed attempts and reads are counted from the first.
 */
const startWorker = (
  options: {
    readonly diePass?: number;
    readonly failPass?: number;
    readonly failCursorReads?: number;
    readonly failSubscriptions?: number;
  } = {},
) =>
  Effect.gen(function* () {
    const events = yield* Queue.unbounded<ApplicationStoredEvent | null>();
    const passes = yield* Queue.unbounded<void>();
    let calls = 0;
    let cursorReads = 0;
    let subscriptions = 0;
    const scriptedIndex = Layer.effect(
      LinkIndex.LinkIndex,
      Effect.map(LinkIndex.LinkIndex, (index) =>
        LinkIndex.LinkIndex.of({
          ...index,
          catchUp: Effect.suspend(() => {
            calls += 1;
            if (calls === options.diePass) return Effect.die("parser defect");
            if (calls === options.failPass) return Effect.fail(lockTimeout);
            return index.catchUp;
          }).pipe(Effect.ensuring(Queue.offer(passes, undefined))),
        }),
      ),
    );
    const store = Layer.mock(OrchestrationEventStore.OrchestrationEventStore)({
      latestApplicationSequence: Effect.suspend(() =>
        ++cursorReads <= (options.failCursorReads ?? 0)
          ? Effect.fail(storeFailure)
          : Effect.succeed(0),
      ),
      streamApplicationEvents: () =>
        Stream.suspend(() =>
          ++subscriptions <= (options.failSubscriptions ?? 0)
            ? Stream.fail(storeFailure)
            : Stream.fromQueue(events).pipe(
                Stream.mapEffect((event) =>
                  event === null ? Effect.fail(storeFailure) : Effect.succeed(event),
                ),
              ),
        ),
    });
    yield* Layer.build(
      LinkIndex.layerWorker.pipe(Layer.provide(scriptedIndex), Layer.provide(store)),
    );
    const passed = Queue.take(passes);
    const publish = (event: ApplicationStoredEvent) => Queue.offer(events, event);
    if (options.failCursorReads === undefined) yield* passed;
    return {
      passed,
      publish,
      disconnect: Queue.offer(events, null),
      /** Projects a domain event, publishes it, and waits for the catch-up it wakes. */
      settle: (event: OrchestrationV2DomainEvent) =>
        Effect.gen(function* () {
          yield* apply([event]);
          yield* publish({ sequence: 1, commandId: null, event });
          yield* passed;
        }),
    };
  });

describe("LinkIndex", () => {
  it.effect("keeps the current owned image attachments for Library only", () =>
    Effect.gen(function* () {
      yield* seed;
      const image = {
        type: "image",
        id: ChatAttachmentId.make("thread-a-00000000-0000-4000-8000-000000000001-png"),
        name: "Uploaded reference.png",
        mimeType: "image/png",
        sizeBytes: 128,
      } satisfies ChatImageAttachment;
      const foreign = {
        ...image,
        id: ChatAttachmentId.make("thread-b-00000000-0000-4000-8000-000000000002-png"),
      };
      const attached = message(threadA, "uploaded", "See the reference", 6, {
        role: "user",
        attachments: [image, foreign],
      });
      yield* apply([attached]);
      const index = yield* LinkIndex.LinkIndex;
      const sql = yield* SqlClient.SqlClient;
      const indexed = sql`SELECT target, label FROM link_mentions WHERE message_id = 'uploaded'`;
      yield* index.catchUp;
      assert.deepEqual(yield* indexed, [{ target: image.id, label: image.name }]);
      assert.deepEqual(yield* targets({ query: "Uploaded reference" }), []);

      yield* sql`UPDATE orchestration_v2_projection_messages
        SET payload_json = json_set(payload_json, '$.attachments', json('[]'))
        WHERE message_id = 'uploaded'`;
      yield* index.catchUp;
      assert.deepEqual(yield* indexed, []);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect(
    "resumes indexing named pictures after the saved cursor and keeps completed entries",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const index = yield* LinkIndex.LinkIndex;
        yield* seed;
        yield* index.catchUp;
        yield* apply([
          message(threadA, "z-picture", "![Menu capture](shots/menu.png)", 6),
          message(threadA, "z-link", "[Build guide](https://example.com/build)", 6),
        ]);
        yield* sql`DELETE FROM link_index_pending`;
        yield* sql`UPDATE link_index_state SET backfill_after = 'b1'`;
        assert.isTrue((yield* search()).indexing);
        yield* index.catchUp;
        const pictures = yield* search({ query: "menu capture" });
        assert.isFalse(pictures.indexing);
        assert.deepEqual(
          pictures.entries.map(({ target, label }) => [target, label]),
          [["shots/menu.png", "Menu capture"]],
        );
        assert.deepEqual(yield* targets({ query: "build guide" }), ["https://example.com/build"]);
        const indexed =
          yield* sql`SELECT mention_id, message_id FROM link_mentions ORDER BY mention_id`;
        yield* index.catchUp;
        assert.deepEqual(
          yield* sql`SELECT mention_id, message_id FROM link_mentions ORDER BY mention_id`,
          indexed,
        );
      }).pipe(Effect.provide(layerTest)),
  );

  it.effect("backfills history into deduped links with counts, ranges and the latest source", () =>
    Effect.gen(function* () {
      yield* seed;
      const index = yield* LinkIndex.LinkIndex;
      assert.isTrue((yield* search()).indexing);
      yield* index.catchUp;

      const result = yield* search();
      assert.isFalse(result.indexing);
      assert.deepEqual(
        result.entries.map((entry) => [
          entry.kind,
          entry.target,
          entry.occurrenceCount,
          entry.threadCount,
          entry.firstSeenAt,
          entry.lastSeenAt,
          entry.latest.messageId,
        ]),
        [
          // Equal times order by key, descending.
          [
            "linear",
            "https://linear.app/acme/issue/A-1",
            2,
            1,
            iso(2),
            iso(5),
            MessageId.make("a3"),
          ],
          ["file", "/tmp/run.log", 2, 2, iso(4), iso(5), MessageId.make("a3")],
          ["file", "src/main.ts", 1, 1, iso(4), iso(4), MessageId.make("b1")],
          [
            "github",
            "https://github.com/acme/app/pull/7",
            1,
            1,
            iso(3),
            iso(3),
            MessageId.make("a2"),
          ],
          ["file", "src/main.ts", 2, 1, iso(2), iso(3), MessageId.make("a2")],
        ],
      );
      const projectAMain = result.entries.at(-1)!;
      assert.deepEqual(projectAMain.file, {
        panelPath: "src/main.ts",
        basename: "main.ts",
        ranges: [{ line: 3 }, { line: 9 }],
      });
      assert.deepEqual(projectAMain.latest, {
        threadId: threadA,
        threadTitle: "Title of thread:a",
        messageId: MessageId.make("a2"),
        runId: null,
        role: "assistant",
        occurredAt: iso(3),
      });

      const drilldown = yield* index.occurrences({
        scope: all,
        order: "oldest",
        key: projectAMain.key,
      });
      assert.deepEqual(
        drilldown.occurrences.map(({ source, range }) => [source.messageId, source.role, range]),
        [
          [MessageId.make("a1"), "user", { line: 3 }],
          [MessageId.make("a2"), "assistant", { line: 9 }],
        ],
      );
      const sharedLog = result.entries.find((entry) => entry.target === "/tmp/run.log")!;
      const inThreadB = yield* index.occurrences({
        scope: { _tag: "thread", threadId: threadB },
        order: "newest",
        key: sharedLog.key,
      });
      assert.deepEqual(
        inThreadB.occurrences.map(({ source }) => source.messageId),
        [MessageId.make("b1")],
      );
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("filters by thread, kind, text and date bounds", () =>
    Effect.gen(function* () {
      yield* seed;
      yield* Effect.flatMap(LinkIndex.LinkIndex, (index) => index.catchUp);
      assert.deepEqual(yield* targets({ scope: { _tag: "thread", threadId: threadB } }), [
        "src/main.ts",
        "/tmp/run.log",
      ]);
      assert.deepEqual(yield* targets({ kinds: ["github", "linear"], order: "oldest" }), [
        "https://linear.app/acme/issue/A-1",
        "https://github.com/acme/app/pull/7",
      ]);
      assert.deepEqual(yield* targets({ kinds: [] }), []);
      assert.deepEqual(yield* targets({ query: "ACME/APP" }), [
        "https://github.com/acme/app/pull/7",
      ]);
      assert.deepEqual(yield* targets({ query: "%" }), []);
      // Counts and times come from occurrences inside the bounds only.
      const bounded = yield* search({ since: iso(3), until: "2026-11-05T00:00:00Z" });
      assert.deepEqual(
        bounded.entries.map((entry) => [entry.target, entry.occurrenceCount]),
        [
          ["src/main.ts", 1],
          ["/tmp/run.log", 1],
          ["https://github.com/acme/app/pull/7", 1],
          ["src/main.ts", 1],
        ],
      );
      const invalid = yield* Effect.result(search({ since: "yesterday" }));
      assert.isTrue(Result.isFailure(invalid) && invalid.failure.reason === "invalid-date");
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("indexes Bitwing ticket keys once per message as their own kind", () =>
    Effect.gen(function* () {
      const index = yield* LinkIndex.LinkIndex;
      yield* createProject(projectA);
      yield* createProject(projectB);
      yield* apply([
        thread(threadA, projectA),
        thread(threadB, projectB),
        message(threadA, "t1", "Start BW-12, then BW-12 again and BW-3", 2, { role: "user" }),
        message(threadA, "t2", "BW-12 is done; https://example.com/docs", 3),
        message(threadB, "t3", "Also BW-12 here, not XBW-12", 4),
      ]);
      yield* index.catchUp;

      const tickets = yield* search({ kinds: ["ticket"], order: "oldest" });
      assert.deepEqual(
        tickets.entries.map((entry) => [
          entry.kind,
          entry.target,
          entry.label,
          entry.occurrenceCount,
          entry.threadCount,
          entry.firstSeenAt,
          entry.lastSeenAt,
          entry.file,
        ]),
        // Equal first times order by key, ascending.
        [
          ["ticket", "BW-12", "BW-12", 3, 2, iso(2), iso(4), undefined],
          ["ticket", "BW-3", "BW-3", 1, 1, iso(2), iso(2), undefined],
        ],
      );
      assert.deepEqual(yield* targets({ query: "bw-1" }), ["BW-12"]);
      assert.deepEqual(yield* targets({ kinds: ["web"] }), ["https://example.com/docs"]);

      const bw12 = tickets.entries.find((entry) => entry.target === "BW-12")!;
      const inThreadA = yield* index.occurrences({
        scope: { _tag: "thread", threadId: threadA },
        order: "oldest",
        key: bw12.key,
      });
      assert.deepEqual(
        inThreadA.occurrences.map(({ source, range }) => [source.messageId, source.role, range]),
        [
          [MessageId.make("t1"), "user", undefined],
          [MessageId.make("t2"), "assistant", undefined],
        ],
      );

      // An index built before tickets were extracted is rebuilt rather than served short.
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE link_index_state SET version = 1`;
      assert.isTrue((yield* search()).indexing);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("follows edits, rolled-back runs, deleted threads and hidden subagents", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const index = yield* LinkIndex.LinkIndex;
      yield* seed;
      yield* index.catchUp;

      // Two edits before the indexer runs queue the message once.
      yield* apply([
        message(threadA, "a2", "Edited to https://github.com/acme/app/pull/9", 3),
        message(threadA, "a2", "Edited to https://github.com/acme/app/pull/8", 3),
      ]);
      yield* index.catchUp;
      assert.include(yield* targets(), "https://github.com/acme/app/pull/8");
      assert.notInclude(yield* targets(), "https://github.com/acme/app/pull/7");

      const run = RunId.make("run:rolled-back");
      yield* sql`
        INSERT INTO orchestration_v2_projection_runs
          (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
        VALUES (${run}, ${threadA}, 1, 'codex', 'rolled_back', ${iso(6)}, '{}')
      `;
      yield* apply([
        message(threadA, "a4", "Undone https://example.com/undone", 6, { runId: run }),
      ]);
      yield* index.catchUp;
      assert.notInclude(yield* targets(), "https://example.com/undone");

      const child = ThreadId.make("thread:subagent");
      yield* apply([
        thread(child, projectA, { subagentOf: threadA }),
        message(child, "c1", "Child https://example.com/child", 6),
      ]);
      yield* index.catchUp;
      assert.notInclude(yield* targets(), "https://example.com/child");
      assert.deepEqual(yield* targets({ scope: { _tag: "thread", threadId: child } }), [
        "https://example.com/child",
      ]);

      yield* sql`
        UPDATE orchestration_v2_projection_threads SET deleted_at = ${iso(7)}
        WHERE thread_id = ${threadB}
      `;
      assert.deepEqual(
        (yield* search()).entries.find((entry) => entry.target === "/tmp/run.log")?.threadCount,
        1,
      );
      const deleted = yield* Effect.result(
        search({ scope: { _tag: "thread", threadId: threadB } }),
      );
      assert.isTrue(Result.isFailure(deleted) && deleted.failure.reason === "thread-not-found");
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("skips messages thread search cannot reach", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const index = yield* LinkIndex.LinkIndex;
      yield* seed;
      const cancelled = RunId.make("run:cancelled");
      yield* sql`
        INSERT INTO orchestration_v2_projection_runs
          (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
        VALUES (${cancelled}, ${threadA}, 1, 'codex', 'cancelled', ${iso(6)}, '{}')
      `;
      yield* apply([
        message(threadA, "notice", "Checks passed https://example.com/notice", 6, {
          role: "user",
          createdBy: "agent",
        }),
        message(threadA, "async-answer:q1", "Use https://example.com/answer", 6, {
          role: "user",
        }),
        message(threadA, "queued", "Never ran https://example.com/queued", 6, {
          role: "user",
          runId: cancelled,
        }),
      ]);
      yield* index.catchUp;
      const found = yield* targets();
      for (const target of [
        "https://example.com/notice",
        "https://example.com/answer",
        "https://example.com/queued",
      ]) {
        assert.notInclude(found, target);
      }
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("drops the links of deleted and re-streaming messages", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const index = yield* LinkIndex.LinkIndex;
      yield* seed;
      yield* index.catchUp;

      yield* sql`DELETE FROM orchestration_v2_projection_messages WHERE message_id = 'a2'`;
      assert.notInclude(yield* targets(), "https://github.com/acme/app/pull/7");

      yield* apply([
        message(threadA, "a3", "Streaming again https://example.com/draft", 5, { streaming: true }),
      ]);
      yield* index.catchUp;
      const reopened = yield* search();
      assert.deepEqual(
        reopened.entries.find((entry) => entry.target === "https://linear.app/acme/issue/A-1")
          ?.occurrenceCount,
        1,
      );
      assert.notInclude(
        reopened.entries.map((entry) => entry.target),
        "https://example.com/draft",
      );
      yield* apply([message(threadA, "a3", "Settled https://example.com/final", 5)]);
      yield* index.catchUp;
      assert.include(yield* targets(), "https://example.com/final");
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("re-resolves file links when a thread's workspace moves", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const index = yield* LinkIndex.LinkIndex;
      yield* createProject(projectA);
      yield* apply([
        thread(threadA, projectA),
        message(threadA, "m1", "See [x](/work/project:a/src/x.ts) and [y](/wt/src/y.ts)", 2),
      ]);
      yield* index.catchUp;
      assert.sameMembers(yield* targets(), ["src/x.ts", "/wt/src/y.ts"]);

      yield* sql`
        UPDATE orchestration_v2_projection_threads
        SET payload_json = json_set(payload_json, '$.worktreePath', '/wt')
        WHERE thread_id = ${threadA}
      `;
      assert.isTrue((yield* search()).indexing);
      yield* index.catchUp;
      assert.sameMembers(yield* targets(), ["/work/project:a/src/x.ts", "src/y.ts"]);

      yield* sql`
        UPDATE orchestration_v2_projection_threads
        SET payload_json = json_set(payload_json, '$.worktreePath', NULL)
        WHERE thread_id = ${threadA}
      `;
      yield* sql`
        UPDATE projection_projects SET workspace_root = '/wt' WHERE project_id = ${projectA}
      `;
      yield* index.catchUp;
      assert.sameMembers(yield* targets(), ["/work/project:a/src/x.ts", "src/y.ts"]);
      assert.isFalse((yield* search()).indexing);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("reports indexing while a settled message waits to be indexed", () =>
    Effect.gen(function* () {
      const index = yield* LinkIndex.LinkIndex;
      yield* seed;
      yield* index.catchUp;
      assert.isFalse((yield* search()).indexing);
      yield* apply([message(threadA, "a9", "New https://example.com/new", 9)]);
      assert.isTrue((yield* search()).indexing);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("rejects an occurrence cursor whose position is not a mention", () =>
    Effect.gen(function* () {
      const index = yield* LinkIndex.LinkIndex;
      yield* seed;
      yield* index.catchUp;
      const key = (yield* search()).entries.find((entry) => entry.target === "/tmp/run.log")!.key;
      const page = yield* index.occurrences({ scope: all, order: "newest", key, limit: 1 });
      const cursor = JSON.parse(Buffer.from(page.nextCursor!, "base64url").toString("utf8"));
      const tampered = Buffer.from(JSON.stringify({ ...cursor, after: "x" })).toString("base64url");
      const result = yield* Effect.result(
        index.occurrences({ scope: all, order: "newest", key, limit: 1, cursor: tampered }),
      );
      assert.isTrue(Result.isFailure(result) && result.failure.reason === "invalid-cursor");
      const next = yield* index.occurrences({
        scope: all,
        order: "newest",
        key,
        limit: 1,
        cursor: page.nextCursor!,
      });
      assert.lengthOf(next.occurrences, 1);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("indexes one message that names more links than a statement can bind", () =>
    Effect.gen(function* () {
      const index = yield* LinkIndex.LinkIndex;
      yield* createProject(projectA);
      const urls = Array.from({ length: 3_500 }, (_, i) => `https://example.com/${i}`);
      yield* apply([thread(threadA, projectA), message(threadA, "dense", urls.join("\n"), 2)]);
      yield* index.catchUp;
      const result = yield* search({ limit: 1 });
      assert.isFalse(result.indexing);
      assert.lengthOf(result.entries, 1);
      assert.isNotNull(result.nextCursor);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("pages with cursors that ignore links indexed after the first page", () =>
    Effect.gen(function* () {
      const index = yield* LinkIndex.LinkIndex;
      yield* createProject(projectA);
      yield* apply([
        thread(threadA, projectA),
        ...Array.from({ length: 7 }, (_, i) =>
          message(threadA, `m${i}`, `https://example.com/${i}`, i + 2),
        ),
      ]);
      yield* index.catchUp;

      const first = yield* search({ limit: 3 });
      assert.deepEqual(
        first.entries.map((entry) => entry.target),
        ["https://example.com/6", "https://example.com/5", "https://example.com/4"],
      );
      yield* apply([message(threadA, "late", "https://example.com/late", 20)]);
      yield* index.catchUp;

      const pages = [first];
      while (pages.at(-1)!.nextCursor !== null) {
        pages.push(yield* search({ limit: 3, cursor: pages.at(-1)!.nextCursor! }));
      }
      assert.deepEqual(
        pages.map((page) => page.entries.map((entry) => entry.target.slice(-1))),
        [["6", "5", "4"], ["3", "2", "1"], ["0"]],
      );
      const changedFilter = yield* Effect.result(
        search({ limit: 3, order: "oldest", cursor: first.nextCursor! }),
      );
      assert.isTrue(
        Result.isFailure(changedFilter) && changedFilter.failure.reason === "invalid-cursor",
      );
      const garbage = yield* Effect.result(search({ cursor: "not-a-cursor" }));
      assert.isTrue(Result.isFailure(garbage) && garbage.failure.reason === "invalid-cursor");
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("keeps mention ids on a repeat pass and rebuilds after an extractor change", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const index = yield* LinkIndex.LinkIndex;
      yield* seed;
      yield* index.catchUp;
      const mentions = sql<{ readonly mentionId: number; readonly target: string }>`
        SELECT mention_id AS "mentionId", target FROM link_mentions ORDER BY mention_id
      `;
      const before = yield* mentions;
      yield* sql`INSERT INTO link_index_pending (message_id) VALUES ('a1'), ('a2'), ('missing')`;
      yield* sql`UPDATE link_index_state SET backfill_after = ''`;
      yield* index.catchUp;
      assert.deepEqual(yield* mentions, before);
      assert.deepEqual(yield* sql`SELECT * FROM link_index_pending`, []);

      yield* sql`UPDATE link_index_state SET version = 0`;
      assert.isTrue((yield* search()).indexing);
      yield* index.catchUp;
      const rebuilt = yield* mentions;
      assert.deepEqual(
        rebuilt.map((row) => row.target).toSorted(),
        before.map((row) => row.target).toSorted(),
      );
      assert.isAbove(rebuilt[0]!.mentionId, before.at(-1)!.mentionId);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect(
    "catches up when a workspace moves or a settled message streams and settles again",
    () =>
      Effect.gen(function* () {
        const worker = yield* startWorker();
        yield* createProject(projectA);
        yield* apply([thread(threadA, projectA)]);
        yield* worker.settle(
          message(threadA, "m1", "See [x](/work/project:a/src/x.ts) and [y](/wt/src/y.ts)", 2),
        );
        assert.sameMembers(yield* targets(), ["src/x.ts", "/wt/src/y.ts"]);

        yield* worker.settle(threadMoved(threadA, projectA, "/wt"));
        assert.sameMembers(yield* targets(), ["/work/project:a/src/x.ts", "src/y.ts"]);
        assert.isFalse((yield* search()).indexing);

        yield* worker.settle(threadMoved(threadA, projectA, null));
        assert.sameMembers(yield* targets(), ["src/x.ts", "/wt/src/y.ts"]);
        yield* worker.publish(yield* projectRootMoved(projectA, "/wt"));
        yield* worker.passed;
        assert.sameMembers(yield* targets(), ["/work/project:a/src/x.ts", "src/y.ts"]);

        yield* worker.settle(
          message(threadA, "m1", "Drafting [z](/wt/src/z.ts)", 2, { streaming: true }),
        );
        assert.deepEqual(yield* targets(), []);
        assert.isFalse((yield* search()).indexing);

        yield* worker.settle(message(threadA, "m1", "Final [z](/wt/src/z.ts)", 2));
        assert.deepEqual(yield* targets(), ["src/z.ts"]);
        assert.isFalse((yield* search()).indexing);
      }).pipe(Effect.provide(layerTest)),
  );

  it.effect("retries a failed pass without waiting for another event", () =>
    Effect.gen(function* () {
      yield* seed;
      // The startup pass dies and the next settled message's pass fails; no event follows either.
      const worker = yield* startWorker({ diePass: 1, failPass: 3 });
      assert.isTrue((yield* search()).indexing);
      yield* TestClock.adjust("1 second");
      yield* worker.passed;
      assert.include(yield* targets(), "https://github.com/acme/app/pull/7");

      yield* worker.settle(message(threadA, "late", "https://example.com/late", 8));
      assert.notInclude(yield* targets(), "https://example.com/late");
      assert.isTrue((yield* search()).indexing);
      yield* TestClock.adjust("1 second");
      yield* worker.passed;
      assert.include(yield* targets(), "https://example.com/late");
      assert.isFalse((yield* search()).indexing);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("resubscribes and catches up after the event store fails", () =>
    Effect.gen(function* () {
      yield* seed;
      // Startup cannot read the cursor once, then the first subscription drops.
      const worker = yield* startWorker({ failCursorReads: 1, failSubscriptions: 1 });
      assert.isTrue((yield* search()).indexing);
      yield* TestClock.adjust("1 second");
      yield* worker.passed;
      assert.include(yield* targets(), "https://github.com/acme/app/pull/7");

      yield* apply([message(threadA, "late", "https://example.com/late", 8)]);
      yield* TestClock.adjust("2 seconds");
      yield* worker.passed;
      assert.include(yield* targets(), "https://example.com/late");
      assert.isFalse((yield* search()).indexing);

      // A settle during backoff never reaches the subscriber. After catch-up the same
      // message's first streaming event must still invalidate the newly indexed links.
      const draft = () => message(threadA, "again", "Draft", 9, { streaming: true });
      yield* worker.settle(draft());
      yield* worker.disconnect;
      yield* apply([message(threadA, "again", "https://example.com/again", 9)]);
      yield* TestClock.adjust("1 second");
      yield* worker.passed;
      assert.include(yield* targets(), "https://example.com/again");
      yield* worker.settle(draft());
      assert.notInclude(yield* targets(), "https://example.com/again");
      assert.isFalse((yield* search()).indexing);
    }).pipe(Effect.provide(layerTest)),
  );
});
