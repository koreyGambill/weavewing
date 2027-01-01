import {
  CommandId,
  EnvironmentId,
  EventId,
  MessageId,
  isListedThreadLineage,
  isOlderSettledThreadShell,
  type OrchestrationProjectShell,
  type OrchestrationV2AppThread,
  OrchestrationV2Command,
  type OrchestrationV2ShellSnapshot,
  type OrchestrationV2ShellStreamItem,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@weave/contracts";
import { assert, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import type * as Schema from "effect/Schema";
import * as SchemaAST from "effect/SchemaAST";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as SqlClient from "effect/sql/SqlClient";

import { applyShellStreamEvents } from "../../../packages/client-runtime/src/state/shellReducer.ts";
import * as EventSink from "./orchestration-v2/EventSink.ts";
import * as EventStore from "./orchestration-v2/EventStore.ts";
import * as Orchestrator from "./orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "./orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "./orchestration-v2/ProjectStore.ts";
import * as ProviderAdapterRegistry from "./orchestration-v2/ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "./orchestration-v2/testkit/ProviderReplayHarness.ts";
import { shellChangesToPublish } from "./orchestration-v2/ShellStream.ts";
import * as ThreadManagement from "./orchestration-v2/ThreadManagementService.ts";
import * as OrchestrationEventStore from "./persistence/OrchestrationEventStore.ts";
import * as SqlitePersistence from "./persistence/Sqlite.ts";
import * as ProjectEnrichment from "./project/ProjectEnrichmentService.ts";
import * as ProjectService from "./project/ProjectService.ts";
import * as ServerSettings from "./serverSettings.ts";
import { unattributed } from "./profiles/wordsOf.testkit.ts";
import { subscribeOrchestrationV2Shell } from "./ws.ts";

const layerTest = Layer.merge(
  EventSink.layer,
  ProviderReplayHarness.layerWithRegistry(
    { name: "shell-resume" },
    ProviderAdapterRegistry.layerFromAdapters([]),
    { databaseLayer: SqlitePersistence.layerMemory, runEffectWorker: false },
  ),
).pipe(
  Layer.provideMerge(Layer.mergeAll(EventStore.layer, ProjectionStore.layer, ProjectStore.layer)),
  Layer.provideMerge(OrchestrationEventStore.layer),
  Layer.provideMerge(SqlitePersistence.layerMemory),
  Layer.provideMerge(ServerSettings.layerTest()),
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

/** Values for what a command asks for besides its thread, by field name. */
const commandFields: Record<string, (pick: (below: number) => number) => unknown> = {
  reason: () => "user",
  scope: () => "thread",
  snoozedUntil: () => "2099-01-01T00:00:00.000Z",
  snapshotAt: () => DateTime.makeUnsafe("2098-01-01T00:00:00.000Z"),
  enabled: (pick) => pick(2) === 0,
  tagged: (pick) => pick(2) === 0,
  tag: (pick) => `Tag ${pick(3)}`,
  group: (pick) => (pick(3) === 0 ? null : `Folder ${pick(3)}`),
  orderKey: (pick) => `a${pick(9)}`,
  visitedAt: () => "2026-12-02T00:00:00.000Z",
  runtimeMode: () => "full-access",
  interactionMode: () => "default",
  modelSelection: (pick) => ({ instanceId: providerInstanceId, model: `gpt-${pick(9)}` }),
};
/** Every command about one thread that those values can fill, from the list of commands itself. */
const threadCommands = OrchestrationV2Command.members.flatMap((member) => {
  const { type, commandId, threadId, ...rest } = member.fields as Record<string, Schema.Top>;
  const name = (type?.ast as SchemaAST.Literal | undefined)?.literal;
  if (typeof name !== "string" || !name.startsWith("thread.") || !commandId || !threadId) return [];
  const needed = Object.keys(rest).filter((field) => !SchemaAST.isOptional(rest[field]!.ast));
  return needed.every((field) => field in commandFields) ? [{ name, needed }] : [];
});

const setup = Effect.fnUntraced(function* (seed: number) {
  const pick = randomFrom(seed);
  const sql = yield* SqlClient.SqlClient;
  let sink = yield* EventSink.EventSinkV2;
  let events = yield* OrchestrationEventStore.OrchestrationEventStore;
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projectIds = [0, 1, 2].map((index) => ProjectId.make(`project-${index}`));
  const threadIds: Array<ThreadId> = [];
  const removedProjects = new Set<ProjectId>();
  const pickOpenProject = () => {
    const open = projectIds.filter((id) => !removedProjects.has(id));
    return open[pick(open.length)]!;
  };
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
    type: "thread.created" | "thread.metadata-updated",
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
  const create = Effect.fnUntraced(function* (
    id: ThreadId,
    fields: Partial<OrchestrationV2AppThread> = {},
  ) {
    step += 1;
    const created = newThread(id, pickOpenProject(), fields);
    threadIds.push(id);
    yield* sink.write({ events: [event(created, "thread.created")] });
  }, Effect.orDie);
  const change = Effect.fnUntraced(function* (
    id: ThreadId,
    fields: Partial<OrchestrationV2AppThread>,
  ) {
    step += 1;
    const next = { ...(yield* store.getThread(id)), ...fields, updatedAt: now() };
    yield* sink.write({ events: [event(next, "thread.metadata-updated")] });
  }, Effect.orDie);
  /** Runs a real command. One the thread refuses in its state changes nothing. */
  const command = Effect.fnUntraced(function* (
    name: string,
    threadId: ThreadId,
    fields: object = {},
  ) {
    step += 1;
    const { needed } = threadCommands.find((entry) => entry.name === name)!;
    yield* orchestrator
      .dispatch(
        unattributed({
          type: name,
          commandId: CommandId.make(`command-${step}`),
          threadId,
          ...Object.fromEntries(needed.map((field) => [field, commandFields[field]!(pick)])),
          ...fields,
        } as OrchestrationV2Command),
      )
      .pipe(Effect.ignore);
  });
  const helpers: Array<ThreadId> = [];
  /** Adds to a thread's transcript, which the shell leaves out for a helper. */
  const say = Effect.fnUntraced(function* (threadId: ThreadId, times = 1) {
    step += 1;
    yield* sink.write({
      events: Array.from({ length: times }, (_, index) => ({
        id: EventId.make(`event-${step}-${index}`),
        type: "message.updated" as const,
        threadId,
        occurredAt: now(),
        payload: {
          id: MessageId.make(`message-${step}`),
          threadId,
          runId: null,
          nodeId: null,
          role: "assistant" as const,
          text: `Said ${step}`,
          attachments: [],
          streaming: false,
          createdBy: "agent" as const,
          creationSource: "provider" as const,
          createdAt: now(),
          updatedAt: now(),
        },
      })),
    });
  }, Effect.orDie);
  const writeThread = Effect.fnUntraced(function* () {
    if (helpers.length > 0 && pick(4) === 0) return yield* say(helpers[pick(helpers.length)]!);
    const id = ThreadId.make(`thread-${pick(60)}`);
    if (!threadIds.includes(id)) {
      const parent = pick(3) === 0 ? threadIds[0] : undefined;
      if (parent !== undefined) helpers.push(id);
      return yield* create(
        id,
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
    }
    if (pick(8) === 0) return yield* say(id);
    if (pick(5) === 0) {
      return yield* change(id, { title: `Title ${step}`, projectId: pickOpenProject() });
    }
    const { name } = threadCommands[pick(threadCommands.length)]!;
    // A settle may be dated before the newest settled threads.
    const early = name === "thread.settle" && pick(2) === 0;
    yield* command(
      name,
      id,
      early ? { settledAt: DateTime.add(start, { minutes: -pick(60) }) } : {},
    );
  });
  /** A write that is taken back, whose sequence numbers the next one gets again. */
  const rollBack = (count: number) =>
    Effect.suspend(() =>
      sql.withTransaction(
        events
          .appendAgentEvents({
            events: Array.from({ length: count }, (_, index) => ({
              ...event(
                newThread(threadIds[index % threadIds.length]!, projectIds[0]!, {}),
                "thread.metadata-updated",
              ),
              id: EventId.make(`rolled-back-${step}-${index}`),
            })),
          })
          .pipe(Effect.andThen(Effect.fail("rolled back" as const))),
      ),
    ).pipe(Effect.ignore);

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
  /** The event store and its writer as a restarted server has them: the same log, no memory. */
  const restarted = Layer.build(
    Layer.fresh(
      EventSink.layer.pipe(
        Layer.provideMerge(EventStore.layer),
        Layer.provideMerge(OrchestrationEventStore.layer),
        Layer.provide(Layer.succeed(ProjectionStore.ProjectionStoreV2, store)),
        Layer.provide(Layer.succeed(ProjectStore.ProjectStoreV2, projects)),
        Layer.provide(Layer.succeed(SqlClient.SqlClient, sql)),
      ),
    ),
  ).pipe(
    Effect.map((services) => ({
      sink: Context.get(services, EventSink.EventSinkV2),
      events: Context.get(services, OrchestrationEventStore.OrchestrationEventStore),
    })),
  );
  const enrichment = yield* PubSub.unbounded();
  const subscribe = (afterSequence?: number, trimmed = false) =>
    subscribeOrchestrationV2Shell({
      ...(trimmed ? { omitIdleSubagents: true, omitOlderSettled: true } : {}),
      ...(afterSequence === undefined ? {} : { afterSequence }),
      requestCompletionMarker: true,
    }).pipe(
      Effect.provideService(OrchestrationEventStore.OrchestrationEventStore, events),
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
    threadIds,
    nextMarker: () => (markers += 1),
    write,
    rollBack,
    create,
    change,
    command,
    say,
    store,
    sql,
    events,
    restarted,
    /** From here on, writes and connections go through a server that remembers nothing. */
    restart: Effect.map(restarted, (next) => {
      sink = next.sink;
      events = {
        ...next.events,
        recentChangesSince: (cursor) =>
          next.events.recentChangesSince(cursor).pipe(Effect.tap(writeMeanwhile)),
      };
    }),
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

const isHelper = (thread: OrchestrationV2ShellSnapshot["threads"][number]) =>
  thread.lineage.relationshipToParent === "subagent";
/**
 * What two devices must agree on. Live updates leave out a row that was sent moments ago and changed
 * only its `updatedAt`, and what a helper's transcript changes in its row.
 */
const agreed = (snapshot: OrchestrationV2ShellSnapshot) => ({
  ...shown(snapshot),
  threads: byId(snapshot.threads).map((thread) => {
    const { updatedAt: _, ...rest } = thread;
    return isHelper(thread)
      ? { id: thread.id, title: thread.title, projectId: thread.projectId }
      : rest;
  }),
});

/** The client's own count of settled threads. Its module needs browser types, so no static import. */
interface ClientCount {
  readonly olderSettledCountKey: (
    threads: OrchestrationV2ShellSnapshot["threads"],
    beforeMs: number,
    removedAt: ReadonlyMap<ThreadId, number>,
  ) => string;
  readonly unloadedOlderSettledCount: (input: {
    readonly olderSettled: () => {
      readonly before: string;
      readonly beforeMs: number;
      readonly counts: ReadonlyMap<ProjectId, number>;
    };
    readonly scopes: ReadonlyArray<{ environmentId: EnvironmentId; projectIds: null }>;
    readonly threads: ReadonlyArray<{
      environmentId: EnvironmentId;
      source: OrchestrationV2ShellSnapshot["threads"][number];
    }>;
  }) => number;
}
const loadClientCount = Effect.promise(() =>
  vi.importActual<ClientCount>("../../../packages/client-runtime/src/state/olderSettledThreads.ts"),
);

/** What a device holds, with the removals its count of older threads watches. */
interface Device {
  readonly held: OrchestrationV2ShellSnapshot;
  readonly removedAt: ReadonlyMap<ThreadId, number>;
}
const receiveOn = (
  device: Device,
  items: ReadonlyArray<OrchestrationV2ShellStreamItem>,
): Device => ({
  held: receive(device.held, items),
  removedAt: new Map([
    ...device.removedAt,
    ...items.flatMap((item) =>
      item.kind === "thread.removed" ? [[item.threadId, item.sequence] as const] : [],
    ),
  ]),
});

/** The number the sidebar shows. It reads the counts again only when its key for them changed. */
const settledShown = Effect.fnUntraced(function* (
  world: World,
  first: OrchestrationV2ShellSnapshot,
  { held, removedAt }: Device,
) {
  const client = yield* loadClientCount;
  const { before, counts } = first.olderSettled!;
  const beforeMs = DateTime.toEpochMillis(DateTime.makeUnsafe(before));
  const key = client.olderSettledCountKey(held.threads, beforeMs, removedAt);
  const known =
    key === client.olderSettledCountKey(first.threads, beforeMs, new Map())
      ? counts
      : (yield* world.store.listOlderSettledThreads({ before: { settledAt: before }, limit: 0 }))
          .counts;
  const environmentId = EnvironmentId.make("environment");
  return (
    held.threads.filter(isSettled).length +
    client.unloadedOlderSettledCount({
      olderSettled: () => ({
        before,
        beforeMs,
        counts: new Map(known.map(({ projectId, count }) => [projectId, count])),
      }),
      scopes: [{ environmentId, projectIds: null }],
      threads: held.threads.map((source) => ({ environmentId, source })),
    })
  );
});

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
  pruned = true,
) {
  // Replay is refused below the pruned boundary, as it is after a very long absence.
  if (pruned) {
    yield* world.sql`
    INSERT INTO orchestration_v2_projection_metadata
      (projection_name, schema_version, last_sequence, updated_at)
    VALUES (${OrchestrationEventStore.EVENT_LOG_PRUNED_THROUGH}, 2,
      (SELECT MAX(sequence) FROM orchestration_events), '2026-12-01T00:00:00.000Z')
    ON CONFLICT (projection_name) DO UPDATE SET last_sequence = excluded.last_sequence`;
  }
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

/** A device whose connection never drops. `after` waits until a marker has come through it. */
const stayConnected = Effect.fnUntraced(function* (
  world: World,
  first: OrchestrationV2ShellSnapshot,
  trimmed: boolean,
) {
  const state = yield* SubscriptionRef.make<Device>({ held: first, removedAt: new Map() });
  yield* (yield* world.subscribe(first.snapshotSequence, trimmed)).pipe(
    Stream.runForEach((item) =>
      SubscriptionRef.update(state, (device) => receiveOn(device, [item])),
    ),
    Effect.forkScoped,
  );
  return (sequence: number) =>
    SubscriptionRef.changes(state).pipe(
      Stream.filter(({ held }) => held.snapshotSequence >= sequence),
      Stream.runHead,
      Effect.map(Option.getOrThrow),
    );
});

const isSettled = (thread: OrchestrationV2ShellSnapshot["threads"][number]) =>
  isListedThreadLineage(thread.lineage) && thread.settledOverride === "settled";

const assertCurrent = Effect.fnUntraced(function* (
  world: World,
  held: OrchestrationV2ShellSnapshot,
  trimmed: boolean,
) {
  const every = shown(yield* world.fresh());
  const mine = shown(held);
  assert.deepEqual(mine.projects, every.projects);
  const ids = new Set(mine.threads.map(({ id }) => id));
  const current = (thread: (typeof held.threads)[number]) =>
    !isHelper(thread) && ids.has(thread.id);
  assert.deepEqual(
    mine.threads.filter(current),
    every.threads.filter(current),
    "every thread held is current",
  );
  if (!trimmed) {
    assert.deepEqual(
      mine.threads.map(({ id }) => id),
      every.threads.map(({ id }) => id),
    );
    return;
  }
  const { before } = held.olderSettled!;
  const beforeMs = DateTime.toEpochMillis(DateTime.makeUnsafe(before));
  const isOlder = (thread: (typeof held.threads)[number]) =>
    isOlderSettledThreadShell(thread, beforeMs);
  const missing = (yield* world.fresh(true)).threads.filter(({ id }) => !ids.has(id));
  assert.isTrue(missing.every(isOlder), "a thread it lacks is on a page below its cut");
  assert.sameMembers(
    held.threads.filter((thread) => isSettled(thread) && !isOlder(thread)).map(({ id }) => id),
    every.threads.filter((thread) => isSettled(thread) && !isOlder(thread)).map(({ id }) => id),
    "every settled thread above its cut is held",
  );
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
  "a returning device ends up where one that stayed connected is (seed %i)",
  (seed) =>
    Effect.gen(function* () {
      const world = yield* setup(seed);
      // Real devices leave out idle helpers and all but the 25 newest settled threads.
      const trimmed = seed % 2 === 0;
      yield* settledLongAgo(world, 40);
      for (let index = 0; index < 25; index++) yield* world.write;
      const first = yield* world.fresh(trimmed);
      const connected = yield* stayConnected(world, first, trimmed);
      const devices: Array<Device> = [0, 1].map(() => ({ held: first, removedAt: new Map() }));

      for (let round = 0; round < 12; round++) {
        for (let index = world.pick(5); index >= 0; index--) yield* world.write;
        const device = world.pick(2);
        if (world.pick(3) === 0) {
          world.onRead(world.change(BUSY, { title: `While reading ${round}` }));
        }
        const cursor = devices[device]!.held.snapshotSequence;
        if (cursor < (yield* world.events.latestApplicationSequence)) {
          const remembered = yield* world.events.recentChangesSince(cursor);
          // `connect` marks everything as pruned, which only the memory answers across.
          yield* world.sql`DELETE FROM orchestration_v2_projection_metadata
            WHERE projection_name = ${OrchestrationEventStore.EVENT_LOG_PRUNED_THROUGH}`;
          const logged = yield* (yield* world.restarted).events.recentChangesSince(cursor);
          assert.isNotNull(remembered);
          assert.isNotNull(logged);
          assert.strictEqual(logged.through, remembered.through);
          for (const helpers of [new Set<ThreadId>(), new Set(world.threadIds)]) {
            assert.deepEqual(
              shellChangesToPublish(logged.changes, cursor, helpers),
              shellChangesToPublish(remembered.changes, cursor, helpers),
            );
          }
        }
        const items = yield* connect(world, devices[device]!.held, trimmed);
        assert.notStrictEqual(items[0]?.kind, "snapshot");
        // The connection may drop partway; what was received stays, and the next round goes on.
        const received = world.pick(4) === 0 ? world.pick(items.length) : items.length;
        const now = receiveOn(devices[device]!, items.slice(0, received));
        devices[device] = now;
        if (received < items.length) continue;
        yield* assertCurrent(world, now.held, trimmed);
        const other = yield* connected(now.held.snapshotSequence);
        assert.deepEqual(agreed(now.held), agreed(other.held));
        assert.deepEqual(now.held.olderSettled, other.held.olderSettled);
        if (!trimmed) continue;
        const settled = (yield* world.fresh()).threads.filter(isSettled).length;
        assert.deepEqual(
          [yield* settledShown(world, first, now), yield* settledShown(world, first, other)],
          [settled, settled],
        );
      }
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.live("the random changes include every command that moves a settled or an open thread", () =>
  Effect.gen(function* () {
    const world = yield* setup(1);
    const moving = new Set<string>();
    for (const { name } of threadCommands) {
      for (const settled of [true, false]) {
        const id = ThreadId.make(`${name}-${settled}`);
        yield* world.create(id, settled ? { settledOverride: "settled", settledAt: start } : {});
        yield* world.command(name, id);
        const now = yield* world.store.getThreadShell(id);
        if ((now !== null && now.archivedAt === null && isSettled(now)) !== settled) {
          moving.add(name);
        }
      }
    }
    assert.includeMembers(
      [...moving],
      [
        "thread.settle",
        "thread.auto-settle",
        "thread.unsettle",
        "thread.pin",
        "thread.archive",
        "thread.delete",
      ],
    );
  }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.live.each(["thread.pin", "thread.archive"])(
  "%s on one of the 25 newest settled threads sends only that thread",
  (name) =>
    Effect.gen(function* () {
      const world = yield* setup(1);
      yield* settledLongAgo(world, 30);
      const held = yield* world.fresh(true);
      const moved = ThreadId.make("thread-3");
      yield* world.command(name, moved);
      const items = yield* connect(world, held, true);
      assert.deepEqual(
        items.map((item) =>
          item.kind === "thread.updated"
            ? item.thread.id
            : item.kind === "thread.removed"
              ? item.threadId
              : item.kind,
        ),
        [moved, "synchronized", MARKER],
      );
      const now = receive(held, items);
      assert.lengthOf(now.threads.filter(isSettled), 24);
      yield* assertCurrent(world, now, true);
      // The 26th is not sent. It heads the page the sidebar reads next.
      const page = yield* world.store.listOlderSettledThreads({
        before: { settledAt: now.olderSettled!.before },
        limit: 1,
      });
      assert.deepEqual(page.threadIds, [ThreadId.make("thread-25")]);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
);

it.live("an idle helper stays left out when only its transcript changed", () =>
  Effect.gen(function* () {
    const world = yield* setup(5);
    yield* settledLongAgo(world, 3);
    const helper = ThreadId.make("helper");
    const rootThreadId = ThreadId.make("thread-0");
    yield* world.create(helper, {
      lineage: { parentThreadId: rootThreadId, relationshipToParent: "subagent", rootThreadId },
    });
    const held = yield* world.fresh(true);
    const sent = (items: ReadonlyArray<OrchestrationV2ShellStreamItem>) =>
      items.map((item) => (item.kind === "thread.updated" ? item.thread.id : item.kind));
    yield* world.say(helper);
    assert.deepEqual(sent(yield* connect(world, held, true)), ["synchronized", MARKER]);
    // Anything else that happens to it is sent, in the place of that event: a device whose
    // connection drops after a later row must not count it as received.
    yield* world.change(helper, { title: "Renamed" });
    yield* world.change(BUSY, { title: "Later" });
    yield* world.say(helper);
    const items = yield* connect(world, held, true);
    assert.deepEqual(sent(items), [MARKER, helper, BUSY, "synchronized", MARKER]);
    yield* assertCurrent(world, receive(held, items), true);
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

it.live("a change written once a restarted server has read its log arrives", () =>
  Effect.gen(function* () {
    const world = yield* setup(6);
    yield* settledLongAgo(world, 3);
    const held = yield* world.fresh(true);
    yield* world.change(ThreadId.make("thread-1"), { title: "Before the restart" });
    // More events than are replayed one by one.
    yield* world.say(BUSY, 1_001);
    yield* world.restart;
    const loads = world.fullLoads();
    // A thread nothing else changed, so no other read can bring its new title along.
    world.onRead(world.change(ThreadId.make("thread-2"), { title: "Once the log was read" }));
    const items = yield* connect(world, held, true, false);
    assert.strictEqual(world.fullLoads(), loads);
    const now = receive(held, items);
    assert.includeMembers(
      now.threads.map(({ title }) => title),
      ["Before the restart", "Once the log was read"],
    );
    yield* assertCurrent(world, now, true);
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
