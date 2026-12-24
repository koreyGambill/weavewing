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
    type: "thread.created" | "thread.metadata-updated" | "thread.deleted" | "thread.archived",
  ) => ({
    id: EventId.make(`event-${step}`),
    type,
    threadId: thread.id,
    occurredAt: thread.updatedAt,
    payload: thread,
  });
  const writeThread = Effect.fnUntraced(function* () {
    step += 1;
    const id = ThreadId.make(`thread-${pick(14)}`);
    const at = now();
    const current = threads.get(id);
    const projectId = projectIds[pick(projectIds.length)]!;
    if (current === undefined || current.deletedAt !== null) {
      if (current !== undefined) return;
      const parent = pick(3) === 0 ? [...threads.keys()][0] : undefined;
      const created: OrchestrationV2AppThread = {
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
        lineage: {
          parentThreadId: parent ?? null,
          relationshipToParent: parent === undefined ? null : "subagent",
          rootThreadId: parent ?? id,
        },
        forkedFrom: null,
        createdAt: at,
        updatedAt: at,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        lastVisitedAt: null,
        deletedAt: null,
      };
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
          change.deletedAt
            ? "thread.deleted"
            : change.archivedAt
              ? "thread.archived"
              : "thread.metadata-updated",
        ),
      ],
    });
  });
  /** A write that is taken back, whose sequence numbers the next one gets again. */
  const failWrite = Effect.suspend(() =>
    sql
      .withTransaction(
        events
          .appendAgentEvents({
            events: [...threads.values()].slice(0, 2).map((thread, index) => ({
              ...event({ ...thread, title: "never happened" }, "thread.metadata-updated"),
              id: EventId.make(`rolled-back-${step}-${index}`),
            })),
          })
          .pipe(Effect.andThen(Effect.fail("rolled back" as const))),
      )
      .pipe(Effect.ignore),
  );

  const write = Effect.suspend((): Effect.Effect<void> => {
    const kind = pick(12);
    if (kind === 0) return failWrite;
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
  const management = {
    listSubagentThreadIds: store.listSubagentThreadIds,
    listActiveShellIndex: store.listActiveShellIndex,
    readShellSnapshot: (options: Parameters<typeof store.readShellSnapshot>[0]) => {
      fullLoads += 1;
      return store.readShellSnapshot(options);
    },
    getThreadShell: store.getThreadShell,
    getShellSnapshot: (options: Parameters<typeof store.getShellSnapshot>[0]) => {
      const first = whileReading;
      whileReading = Effect.void;
      return store.getShellSnapshot(options).pipe(Effect.tap(() => first));
    },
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
    write,
    sql,
    events,
    subscribe,
    fresh,
    fullLoads: () => fullLoads,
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
) => {
  const refreshes = items.filter((item) => item.kind === "snapshot");
  // A marked refresh of the project list comes first and leaves the threads and the cursor alone.
  const projects = refreshes.at(-1)?.snapshot.projects ?? held.projects;
  return applyShellStreamEvents(
    { ...held, projects },
    items.flatMap((item) => ("sequence" in item ? [item] : [])),
  );
};

it.effect.each(Array.from({ length: 12 }, (_, seed) => seed + 1))(
  "a returning device ends up with what a full load shows (seed %i)",
  (seed) =>
    Effect.gen(function* () {
      const world = yield* setup(seed);
      for (let index = 0; index < 25; index++) yield* world.write;
      // Real devices leave out idle helpers and older settled threads.
      const trimmed = seed % 2 === 0;
      const first = yield* world.fresh(trimmed);
      const devices = [first, first];
      const loadsBefore = world.fullLoads();
      let compared = 0;
      let fullLoads = 0;

      for (let round = 0; round < 12; round++) {
        for (let index = world.pick(25); index >= 0; index--) yield* world.write;
        // Replay is refused below the pruned boundary, as it is after a very long absence.
        yield* world.sql`
          INSERT INTO orchestration_v2_projection_metadata
            (projection_name, schema_version, last_sequence, updated_at)
          VALUES (${OrchestrationEventStore.EVENT_LOG_PRUNED_THROUGH}, 2,
            (SELECT MAX(sequence) FROM orchestration_events), '2026-12-01T00:00:00.000Z')
          ON CONFLICT (projection_name) DO UPDATE SET last_sequence = excluded.last_sequence`;
        const device = world.pick(2);
        if (world.pick(3) === 0) world.onRead(world.write);
        const items = yield* (yield* world.subscribe(
          devices[device]!.snapshotSequence,
          trimmed,
        )).pipe(
          Stream.takeUntil((item) => item.kind === "synchronized"),
          Stream.runCollect,
        );
        if (world.pick(4) === 0) {
          // The connection drops partway; what was received stays, and the next round goes on.
          devices[device] = receive(devices[device]!, items.slice(0, world.pick(items.length)));
          continue;
        }
        devices[device] = receive(devices[device]!, items);
        // What was written while the list was read follows live, from where the list ended.
        const head = yield* world.events.latestApplicationSequence;
        if (devices[device]!.snapshotSequence < head) {
          const rest = yield* (yield* world.subscribe(
            devices[device]!.snapshotSequence,
            trimmed,
          )).pipe(
            Stream.takeUntil((item) => item.kind === "synchronized"),
            Stream.runCollect,
          );
          devices[device] = receive(devices[device]!, rest);
        }
        compared += 1;
        fullLoads += 1;
        const held = shown(devices[device]!);
        const every = shown(yield* world.fresh());
        if (trimmed) {
          const wanted = shown(yield* world.fresh(true));
          fullLoads += 1;
          const ids = new Set(held.threads.map(({ id }) => id));
          // It may still hold a row the trimmed list no longer has, as with live updates, but
          // every row it holds is current and none is missing.
          assert.includeMembers(
            [...ids],
            wanted.threads.map(({ id }) => id),
          );
          assert.deepEqual(
            held.threads,
            every.threads.filter(({ id }) => ids.has(id)),
          );
          assert.deepEqual(held.projects, every.projects);
        } else {
          assert.deepEqual(held, every);
        }
      }
      assert.isAbove(compared, 3);
      assert.strictEqual(
        world.fullLoads() - loadsBefore,
        fullLoads,
        "the returning device itself never needed the whole list",
      );
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
);
