import {
  EventId,
  type OrchestrationProjectShell,
  type OrchestrationV2AppThread,
  type OrchestrationV2ShellSnapshot,
  type OrchestrationV2ShellStreamItem,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@weave/contracts";
import { assert, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import { applyShellStreamEvents } from "../../../packages/client-runtime/src/state/shellReducer.ts";
import * as EventSink from "./orchestration-v2/EventSink.ts";
import * as EventStore from "./orchestration-v2/EventStore.ts";
import * as ProjectionStore from "./orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "./orchestration-v2/ProjectStore.ts";
import * as ThreadManagement from "./orchestration-v2/ThreadManagementService.ts";
import * as OrchestrationEventStore from "./persistence/OrchestrationEventStore.ts";
import * as SqlitePersistence from "./persistence/Sqlite.ts";
import * as ProjectEnrichment from "./project/ProjectEnrichmentService.ts";
import * as ProjectService from "./project/ProjectService.ts";
import { subscribeOrchestrationV2Shell } from "./ws.ts";

const layerTest = EventSink.layer.pipe(
  Layer.provideMerge(Layer.mergeAll(EventStore.layer, ProjectionStore.layer, ProjectStore.layer)),
  Layer.provideMerge(OrchestrationEventStore.layer),
  Layer.provideMerge(SqlitePersistence.layerMemory),
);
const providerInstanceId = ProviderInstanceId.make("codex");
const start = DateTime.makeUnsafe("2026-12-01T00:00:00.000Z");

/** Repeatable, so a failing round can be run again by its seed. */
const randomFrom = (seed: number) => {
  let state = seed;
  return (below: number) => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return Math.floor((state / 2_147_483_648) * below);
  };
};

const setup = Effect.fnUntraced(function* (seed: number) {
  const pick = randomFrom(seed);
  const sql = yield* SqlClient.SqlClient;
  const sink = yield* EventSink.EventSinkV2;
  const events = yield* OrchestrationEventStore.OrchestrationEventStore;
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const projectIds = [0, 1, 2].map((index) => ProjectId.make(`project-${index}`));
  const threads = new Map<ThreadId, OrchestrationV2AppThread>();
  const removedProjects = new Set<ProjectId>();
  let step = 0;
  let markers = 0;
  const now = () => DateTime.add(start, { seconds: step });

  const writeProject = Effect.fnUntraced(function* (projectId: ProjectId, deleted = false) {
    step += 1;
    const at = DateTime.formatIso(now());
    const base = {
      eventId: EventId.make(`project-event-${step}`),
      aggregateKind: "project" as const,
      aggregateId: projectId,
      occurredAt: at,
      commandId: null,
      causationEventId: null,
      correlationId: null,
      metadata: {},
    };
    const known = Option.isSome(yield* projects.getShell(projectId));
    yield* sql
      .withTransaction(
        events
          .appendProjectEvent(
            deleted
              ? { ...base, type: "project.deleted", payload: { projectId, deletedAt: at } }
              : known
                ? {
                    ...base,
                    type: "project.meta-updated",
                    payload: { projectId, title: `Renamed ${step}`, updatedAt: at },
                  }
                : {
                    ...base,
                    type: "project.created",
                    payload: {
                      projectId,
                      title: projectId,
                      workspaceRoot: `/tmp/${projectId}`,
                      defaultModelSelection: null,
                      scripts: [],
                      createdAt: at,
                      updatedAt: at,
                    },
                  },
          )
          .pipe(Effect.tap((event) => projects.apply(event))),
      )
      .pipe(Effect.flatMap((event) => events.publishCommitted([event])));
    if (deleted) removedProjects.add(projectId);
  });

  const event = (
    thread: OrchestrationV2AppThread,
    type:
      | "thread.created"
      | "thread.metadata-updated"
      | "thread.deleted"
      | "thread.archived"
      | "thread.unsettled",
  ) => ({
    id: EventId.make(`event-${step}`),
    type,
    threadId: thread.id,
    occurredAt: thread.updatedAt,
    payload: thread,
  });
  const newThread = (
    id: ThreadId,
    projectId: ProjectId,
    fields: Partial<OrchestrationV2AppThread>,
  ): OrchestrationV2AppThread => ({
    createdBy: "user",
    creationSource: "web",
    id,
    projectId,
    title: `New ${step}`,
    providerInstanceId,
    modelSelection: { instanceId: providerInstanceId, model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
    forkedFrom: null,
    createdAt: now(),
    updatedAt: now(),
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
    ...fields,
  });
  const writeThread = Effect.fnUntraced(function* () {
    step += 1;
    const id = ThreadId.make(`thread-${pick(60)}`);
    const at = now();
    const current = threads.get(id);
    const projectId = projectIds[pick(projectIds.length)]!;
    if (current === undefined || current.deletedAt !== null) {
      if (current !== undefined) return;
      const parent = pick(3) === 0 ? [...threads.keys()][0] : undefined;
      const created = newThread(
        id,
        projectId,
        parent === undefined
          ? {}
          : {
              lineage: {
                parentThreadId: parent,
                relationshipToParent: "subagent",
                rootThreadId: parent,
              },
            },
      );
      threads.set(id, created);
      yield* sink.write({ events: [event(created, "thread.created")] });
      return;
    }
    const changes: ReadonlyArray<Partial<OrchestrationV2AppThread>> = [
      { title: `Title ${step}` },
      { archivedAt: at },
      { archivedAt: null },
      { projectId },
      { snoozedUntil: DateTime.add(at, { hours: 1 }), snoozedAt: at },
      { snoozedUntil: null, snoozedAt: null },
      { settledOverride: "settled", settledAt: at },
      { settledOverride: null, settledAt: null },
      { pinnedAt: at },
      { sidebarGroup: `Folder ${pick(3)}` },
      { deletedAt: at },
    ];
    const change = changes[pick(changes.length)]!;
    const next = { ...current, ...change, updatedAt: at };
    threads.set(id, next);
    yield* sink.write({
      events: [
        event(
          next,
          change.settledOverride === null
            ? "thread.unsettled"
            : change.deletedAt
              ? "thread.deleted"
              : change.archivedAt
                ? "thread.archived"
                : "thread.metadata-updated",
        ),
      ],
    });
  });
  const change = Effect.fnUntraced(function* (
    id: ThreadId,
    fields: Partial<OrchestrationV2AppThread>,
    type: Parameters<typeof event>[1] = "thread.metadata-updated",
  ) {
    step += 1;
    const next = { ...threads.get(id)!, ...fields, updatedAt: now() };
    threads.set(id, next);
    yield* sink.write({ events: [event(next, type)] });
  }, Effect.orDie);
  const create = Effect.fnUntraced(function* (
    id: ThreadId,
    fields: Partial<OrchestrationV2AppThread> = {},
  ) {
    step += 1;
    const created = newThread(id, projectIds[pick(projectIds.length)]!, fields);
    threads.set(id, created);
    yield* sink.write({ events: [event(created, "thread.created")] });
  }, Effect.orDie);
  /** A write that is taken back, whose sequence numbers the next one gets again. */
  const rollBack = (count: number) =>
    Effect.suspend(() => {
      const current = [...threads.values()];
      return sql.withTransaction(
        events
          .appendAgentEvents({
            events: Array.from({ length: count }, (_, index) => ({
              ...event(
                { ...current[index % current.length]!, title: "never happened" },
                "thread.metadata-updated",
              ),
              id: EventId.make(`rolled-back-${step}-${index}`),
            })),
          })
          .pipe(Effect.andThen(Effect.fail("rolled back" as const))),
      );
    }).pipe(Effect.ignore);

  const write = Effect.suspend((): Effect.Effect<void> => {
    const kind = pick(12);
    if (kind === 0) return rollBack(1 + pick(4));
    if (kind > 1) return writeThread().pipe(Effect.orDie);
    const projectId = projectIds[pick(projectIds.length)]!;
    return removedProjects.has(projectId)
      ? Effect.void
      : writeProject(projectId, pick(6) === 0 && removedProjects.size < 2).pipe(Effect.orDie);
  });

  for (const projectId of projectIds) yield* writeProject(projectId);

  let fullLoads = 0;
  /** Runs once a subscription starts to read the threads it is about to send. */
  let whileReading: Effect.Effect<void> = Effect.void;
  const writeMeanwhile = () => {
    const write = whileReading;
    whileReading = Effect.void;
    return write;
  };
  const management = {
    listActiveSubagentThreadIds: store.listActiveSubagentThreadIds,
    listActiveShellIndex: store.listActiveShellIndex,
    readShellSnapshot: (options: Parameters<typeof store.readShellSnapshot>[0]) => {
      fullLoads += 1;
      return store.readShellSnapshot(options);
    },
    getThreadShell: (id: ThreadId) => store.getThreadShell(id).pipe(Effect.tap(writeMeanwhile)),
    getShellSnapshot: (options: Parameters<typeof store.getShellSnapshot>[0]) =>
      store.getShellSnapshot(options).pipe(Effect.tap(writeMeanwhile)),
  } as unknown as ThreadManagement.ThreadManagementService["Service"];
  const enrichment = yield* PubSub.unbounded();
  const subscribe = (afterSequence?: number, trimmed = false) =>
    subscribeOrchestrationV2Shell({
      ...(trimmed ? { omitIdleSubagents: true, omitOlderSettled: true } : {}),
      ...(afterSequence === undefined ? {} : { afterSequence }),
      requestCompletionMarker: true,
    }).pipe(
      Effect.provideService(ThreadManagement.ThreadManagementService, management),
      Effect.provideService(ProjectStore.ProjectStoreV2, projects),
      Effect.provideService(ProjectService.ProjectService, {
        getShell: projects.getShell,
      } as unknown as ProjectService.ProjectService["Service"]),
      Effect.provideService(ProjectEnrichment.ProjectEnrichmentService, {
        subscribeChanges: PubSub.subscribe(enrichment),
        getAvailable: () =>
          Effect.succeed({
            repositoryIdentity: null,
            faviconPath: null,
            repositoryIdentityResolved: false,
          }),
      } as unknown as ProjectEnrichment.ProjectEnrichmentService["Service"]),
    );
  /** What a device that holds nothing gets. */
  const fresh = Effect.fnUntraced(function* (trimmed = false) {
    const items = yield* (yield* subscribe(undefined, trimmed)).pipe(
      Stream.takeUntil((item) => item.kind === "synchronized"),
      Stream.runCollect,
    );
    const first = items[0];
    assert.isTrue(first?.kind === "snapshot");
    return (first as Extract<OrchestrationV2ShellStreamItem, { kind: "snapshot" }>).snapshot;
  });
  return {
    pick,
    nextMarker: () => (markers += 1),
    write,
    rollBack,
    create,
    change,
    sql,
    events,
    subscribe,
    fresh,
    fullLoads: () => fullLoads,
    /** Writes what no read of single threads has triggered, as when the whole list was sent. */
    onReadNow: writeMeanwhile,
    onRead: (effect: Effect.Effect<void>) => {
      whileReading = effect;
    },
  };
});

const byId = <A extends { readonly id: string }>(rows: ReadonlyArray<A>) =>
  rows.toSorted((left, right) => (left.id < right.id ? -1 : 1));
const shown = (snapshot: OrchestrationV2ShellSnapshot) => ({
  threads: byId(snapshot.threads),
  projects: byId<OrchestrationProjectShell>(snapshot.projects),
});
/** The client's own handling of what the subscription sends it. */
const receive = (
  held: OrchestrationV2ShellSnapshot,
  items: ReadonlyArray<OrchestrationV2ShellStreamItem>,
) =>
  items.reduce(
    (state, item) =>
      item.kind === "snapshot"
        ? item.snapshot
        : "sequence" in item
          ? applyShellStreamEvents(state, [item])
          : state,
    held,
  );

const MARKER = ThreadId.make("marker");
const BUSY = ThreadId.make("busy");
type World = Effect.Success<ReturnType<typeof setup>>;

/**
 * One connection from start to live: what it sends until a change made after "synchronized" has
 * come through it. Everything it sent live before that has then arrived as well.
 */
const connect = Effect.fnUntraced(function* (
  world: World,
  held: OrchestrationV2ShellSnapshot,
  trimmed: boolean,
) {
  // Replay is refused below the pruned boundary, as it is after a very long absence.
  yield* world.sql`
    INSERT INTO orchestration_v2_projection_metadata
      (projection_name, schema_version, last_sequence, updated_at)
    VALUES (${OrchestrationEventStore.EVENT_LOG_PRUNED_THROUGH}, 2,
      (SELECT MAX(sequence) FROM orchestration_events), '2026-12-01T00:00:00.000Z')
    ON CONFLICT (projection_name) DO UPDATE SET last_sequence = excluded.last_sequence`;
  const title = `Marker ${world.nextMarker()}`;
  return yield* (yield* world.subscribe(held.snapshotSequence, trimmed)).pipe(
    Stream.tap((item) => {
      if (item.kind !== "synchronized") return Effect.void;
      // The marker comes last, so nothing may still be waiting to be written.
      return world.onReadNow().pipe(Effect.andThen(world.change(MARKER, { title })));
    }),
    Stream.takeUntil((item) => item.kind === "thread.updated" && item.thread.title === title),
    Stream.runCollect,
  );
});

const assertCurrent = Effect.fnUntraced(function* (
  world: World,
  held: OrchestrationV2ShellSnapshot,
  trimmed: boolean,
) {
  const every = shown(yield* world.fresh());
  const mine = shown(held);
  assert.deepEqual(mine.projects, every.projects);
  if (!trimmed) {
    assert.deepEqual(mine.threads, every.threads);
    return;
  }
  const wanted = yield* world.fresh(true);
  const ids = new Set(mine.threads.map(({ id }) => id));
  assert.includeMembers(
    [...ids],
    wanted.threads.map(({ id }) => id),
    "no thread is missing",
  );
  assert.deepEqual(
    mine.threads,
    every.threads.filter(({ id }) => ids.has(id)),
    "every thread held is current",
  );
  assert.deepEqual(held.olderSettled?.before, wanted.olderSettled?.before);
  assert.sameDeepMembers(
    [...(held.olderSettled?.counts ?? [])],
    [...(wanted.olderSettled?.counts ?? [])],
  );
  // As with live updates, it may keep a helper that went idle, never another thread too many.
  const wantedIds = new Set(wanted.threads.map(({ id }) => id));
  for (const thread of mine.threads) {
    if (!wantedIds.has(thread.id)) {
      assert.strictEqual(thread.lineage.relationshipToParent, "subagent", thread.id);
    }
  }
});

const settledLongAgo = Effect.fnUntraced(function* (world: World, count: number) {
  for (let index = 0; index < count; index++) {
    yield* world.create(ThreadId.make(`thread-${index}`), {
      settledOverride: "settled",
      settledAt: DateTime.add(start, { minutes: -index }),
    });
  }
  yield* world.create(MARKER);
  yield* world.create(BUSY);
});

it.live.each(Array.from({ length: 12 }, (_, seed) => seed + 1))(
  "a returning device ends up with what a full load shows (seed %i)",
  (seed) =>
    Effect.gen(function* () {
      const world = yield* setup(seed);
      // Real devices leave out idle helpers and all but the 25 newest settled threads.
      const trimmed = seed % 2 === 0;
      yield* settledLongAgo(world, 40);
      for (let index = 0; index < 25; index++) yield* world.write;
      const first = yield* world.fresh(trimmed);
      const devices = [first, first];
      let reloaded = 0;

      for (let round = 0; round < 12; round++) {
        for (let index = world.pick(5); index >= 0; index--) yield* world.write;
        const device = world.pick(2);
        if (world.pick(3) === 0) {
          world.onRead(world.change(BUSY, { title: `While reading ${round}` }));
        }
        const items = yield* connect(world, devices[device]!, trimmed);
        if (items[0]?.kind === "snapshot") reloaded += 1;
        // The connection may drop partway; what was received stays, and the next round goes on.
        const received = world.pick(4) === 0 ? world.pick(items.length) : items.length;
        devices[device] = receive(devices[device]!, items.slice(0, received));
        if (received === items.length) yield* assertCurrent(world, devices[device]!, trimmed);
      }
      // Without a settled thread that moves, no device needs the whole list again.
      yield* world.change(MARKER, { title: "Nothing settled moves" });
      const items = yield* connect(world, devices[0]!, trimmed);
      devices[0] = receive(devices[0]!, items);
      yield* assertCurrent(world, devices[0], trimmed);
      yield* world.change(MARKER, { title: "Nothing settled moves again" });
      const last = yield* connect(world, devices[0], trimmed);
      assert.notInclude(
        last.map(({ kind }) => kind),
        "snapshot",
      );
      yield* assertCurrent(world, receive(devices[0], last), trimmed);
      if (!trimmed) assert.strictEqual(reloaded, 0);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.live("a thread takes the place of an archived one among the newest settled", () =>
  Effect.gen(function* () {
    const world = yield* setup(1);
    yield* settledLongAgo(world, 30);
    const held = yield* world.fresh(true);
    const next = ThreadId.make("thread-25");
    assert.notInclude(
      held.threads.map(({ id }) => id),
      next,
    );
    yield* world.change(
      ThreadId.make("thread-3"),
      { archivedAt: DateTime.add(start, { hours: 1 }) },
      "thread.archived",
    );
    const now = receive(held, yield* connect(world, held, true));
    assert.include(
      now.threads.map(({ id }) => id),
      next,
    );
    yield* assertCurrent(world, now, true);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.live("a rolled-back write leaves no trace in what a returning device gets", () =>
  Effect.gen(function* () {
    const world = yield* setup(2);
    yield* settledLongAgo(world, 3);
    const held = yield* world.fresh(true);
    yield* world.change(MARKER, { title: "Real" });
    yield* world.rollBack(3_000);
    const items = yield* connect(world, held, true);
    const head = yield* world.events.latestApplicationSequence;
    const sequences = items.flatMap((item) => ("sequence" in item ? [item.sequence] : []));
    assert.deepEqual(sequences, [head - 1, head]);
    yield* assertCurrent(world, receive(held, items), true);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.live("an update written while the list is read arrives on the same connection", () =>
  Effect.gen(function* () {
    const world = yield* setup(3);
    yield* settledLongAgo(world, 3);
    const held = yield* world.fresh(true);
    yield* world.change(BUSY, { title: "Before" });
    world.onRead(world.change(BUSY, { title: "While reading" }));
    const items = yield* connect(world, held, true);
    assert.deepEqual(
      items.map((item) =>
        item.kind === "thread.updated" && item.thread.id === BUSY ? item.thread.title : item.kind,
      ),
      ["Before", "synchronized", "While reading", "thread.updated"],
    );
    yield* assertCurrent(world, receive(held, items), true);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.live("a failed outer transaction leaves no trace, even after a nested write published", () =>
  Effect.gen(function* () {
    const world = yield* setup(4);
    yield* settledLongAgo(world, 3);
    const held = yield* world.fresh(true);
    yield* world.change(MARKER, { title: "Real" });
    yield* world.sql
      .withTransaction(
        world
          .change(BUSY, { title: "never happened" })
          .pipe(Effect.andThen(Effect.fail("outer failed" as const))),
      )
      .pipe(Effect.ignore);
    const head = yield* world.events.latestApplicationSequence;
    const recent = yield* world.events.recentChangesSince(held.snapshotSequence);
    assert.isTrue(recent === null || recent.through === head);
    yield* assertCurrent(world, receive(held, yield* connect(world, held, true)), true);
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);
