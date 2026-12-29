import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import type * as ProviderAdapter from "@weave/provider-core/server/ProviderAdapter";
import { makeSubagentChildThread } from "@weave/provider-core/server/subagentProjection";
import {
  CommandId,
  EnvironmentId,
  EventId,
  GroupId,
  NodeId,
  ProfileId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type GroupCommand,
  type OrchestrationV2AppThread,
  type OrchestrationV2Command,
} from "@weave/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import { localCliIdentity, McpInvocationContext } from "../mcp/McpInvocationContext.ts";
import * as Notifications from "../notifications/NotificationService.ts";
import { CodexProviderCapabilitiesV2 } from "../orchestration-v2/Adapters/CodexAdapterV2.ts";
import { EventSinkV2 } from "../orchestration-v2/EventSink.ts";
import * as Groups from "../orchestration-v2/groups/GroupService.ts";
import { OrchestratorV2 } from "../orchestration-v2/Orchestrator.ts";
import { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "../orchestration-v2/testkit/ProviderReplayHarness.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import { TicketTracker } from "../ticketTracker/TicketTracker.ts";

const environmentId = EnvironmentId.make("environment:replay");
const projectId = ProjectId.make("project");
const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "test-model" };
const work = ProfileId.make("profile-first");
const personal = ProfileId.make("profile-second");
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No provider process needed for these commands"),
} as ProviderAdapter.ProviderAdapterV2["Service"];
const database = SqlitePersistence.layerMemory;
const layer = Groups.layer.pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      ProviderReplayHarness.layerWithRegistry(
        { name: "profile-homes" },
        ProviderAdapterRegistry.layerFromAdapters([adapter]),
        { databaseLayer: database, runEffectWorker: false },
      ),
      database,
      ServerSettings.layerTest(),
      NodeServices.layer,
      Notifications.layer.pipe(Layer.provide(Layer.merge(database, NodeCrypto.layer))),
      Layer.succeed(ServerEnvironmentIdentity, { getEnvironmentId: Effect.succeed(environmentId) }),
      Layer.mock(TicketTracker)({}),
    ),
  ),
);

const setUp = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const sink = yield* EventSinkV2;
  const at = yield* DateTime.now;
  const timestamp = DateTime.formatIso(at);
  for (const [order, id] of [work, personal].entries())
    yield* sql`INSERT INTO profiles ${sql.insert({
      profile_id: id,
      name: id,
      symbol: "briefcase",
      color: "blue",
      sort_order: order,
      is_first: order === 0 ? 1 : 0,
      created_at: timestamp,
      updated_at: timestamp,
    })}`;
  const commandId = CommandId.make("create-project");
  yield* sink.commitProjectCommand({
    commandId,
    projectId,
    commandType: "project.create",
    acceptedAt: at,
    event: {
      eventId: EventId.make(commandId),
      type: "project.created",
      aggregateKind: "project",
      aggregateId: projectId,
      occurredAt: timestamp,
      commandId,
      causationEventId: null,
      correlationId: null,
      metadata: {},
      payload: {
        projectId,
        title: "Project",
        workspaceRoot: "/workspace/project",
        defaultModelSelection: null,
        scripts: [],
        createdAt: timestamp,
        updatedAt: timestamp,
      },
    },
  });
});

type Create = Extract<OrchestrationV2Command, { readonly type: "thread.create" }>;
const start = Effect.fn("homesTest.start")(function* (id: string, rest: Partial<Create> = {}) {
  const threadId = ThreadId.make(id);
  yield* (yield* OrchestratorV2).dispatch({
    type: "thread.create",
    commandId: CommandId.make(`create:${id}`),
    threadId,
    projectId,
    title: id,
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
    ...rest,
  });
  return threadId;
});
const homeOf = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const store = yield* ProjectionStoreV2;
    const { homeProfileId } = yield* store.getThread(threadId);
    // The list shows the same home as the thread itself.
    assert.equal((yield* store.getThreadShell(threadId))?.homeProfileId, homeProfileId);
    return homeProfileId;
  });
const store = (
  type: "thread.created" | "thread.metadata-updated",
  thread: OrchestrationV2AppThread,
) =>
  Effect.flatMap(EventSinkV2, (sink) =>
    sink.write({
      events: [
        {
          id: EventId.make(`${type}:${thread.id}:${thread.title}`),
          type,
          threadId: thread.id,
          occurredAt: thread.createdAt,
          payload: thread,
        },
      ],
    }),
  );
const as = (caller: { readonly thread?: ThreadId; readonly postingIdentity?: string }) =>
  Effect.provideService(McpInvocationContext, {
    environmentId,
    requestNamespace: "test",
    issuedAt: 0,
    capabilities: new Set(["orchestration"]),
    thread:
      caller.thread === undefined
        ? undefined
        : { threadId: caller.thread, providerSessionId: "s", providerInstanceId: instanceId },
    client:
      caller.postingIdentity === undefined
        ? undefined
        : { postingIdentity: caller.postingIdentity },
  } as never);

it.effect("starts a thread where the user is, and where an agent belongs", () =>
  Effect.gen(function* () {
    yield* setUp;
    const mine = yield* start("mine", { homeProfileId: personal });
    assert.equal(yield* homeOf(mine), personal);
    // The first profile is never named, and one that is gone leaves its threads to the first.
    const plain = yield* start("plain", { homeProfileId: work });
    assert.isUndefined(yield* homeOf(plain));
    assert.isUndefined(
      yield* homeOf(yield* start("lost", { homeProfileId: ProfileId.make("deleted") })),
    );

    // An agent can't choose: not for itself, not through its command line, and not from outside.
    const byAgent = yield* start("by-agent", { homeProfileId: work }).pipe(as({ thread: mine }));
    assert.equal(yield* homeOf(byAgent), personal);
    const byPlain = yield* start("by-plain", { homeProfileId: personal }).pipe(
      as({ thread: plain }),
    );
    assert.isUndefined(yield* homeOf(byPlain));
    const byShell = yield* start("by-shell").pipe(as({ postingIdentity: localCliIdentity(mine) }));
    assert.equal(yield* homeOf(byShell), personal);
    const outside = yield* start("outside", { homeProfileId: personal }).pipe(
      as({ postingIdentity: "someone" }),
    );
    assert.isUndefined(yield* homeOf(outside));
    // The server's own session goes with its work, whoever caused it.
    const system = yield* start("system", { homeProfileId: personal, createdBy: "system" }).pipe(
      as({ thread: plain }),
    );
    assert.equal(yield* homeOf(system), personal);
  }).pipe(Effect.provide(layer)),
);

it.effect("keeps helpers with their parent and a stored home through late writes", () =>
  Effect.gen(function* () {
    yield* setUp;
    const projections = yield* ProjectionStoreV2;
    const mine = yield* start("mine", { homeProfileId: personal });
    const parent = yield* projections.getThread(mine);
    const { homeProfileId: _home, ...before } = parent;
    const helper = (id: string, parentThread: OrchestrationV2AppThread) =>
      makeSubagentChildThread({
        parentThread,
        childThreadId: ThreadId.make(id),
        parentNodeId: NodeId.make(`node:${id}`),
        activeProviderThreadId: null,
        providerInstanceId: instanceId,
        modelSelection,
        title: id,
        now: parent.createdAt,
        createdBy: "agent",
        creationSource: "provider",
      });
    // The provider built it from the parent as it was before a move, and shown elsewhere.
    const child = helper("child", { ...before, shownInProfileIds: [work] });
    yield* store("thread.created", child);
    assert.equal(yield* homeOf(child.id), personal);
    assert.isUndefined((yield* projections.getThread(child.id)).shownInProfileIds);
    const grandchild = helper("grandchild", child);
    yield* store("thread.created", grandchild);
    assert.equal(yield* homeOf(grandchild.id), personal);

    // A writer that read the thread before the move can't take it back.
    yield* store("thread.metadata-updated", { ...before, title: "Renamed" });
    assert.equal((yield* projections.getThread(mine)).title, "Renamed");
    assert.equal(yield* homeOf(mine), personal);
    const plain = yield* start("plain");
    yield* store("thread.metadata-updated", {
      ...(yield* projections.getThread(plain)),
      homeProfileId: personal,
    });
    assert.isUndefined(yield* homeOf(plain));
  }).pipe(Effect.provide(layer)),
);

it.effect("gives an arc or folder the profile of its maker, and its contents the same", () =>
  Effect.gen(function* () {
    yield* setUp;
    const groups = yield* Groups.GroupService;
    const [arc, goal, folder, inner] = [1, 2, 3, 4].map((n) =>
      GroupId.make(`00000000-0000-4000-8000-00000000000${n}`),
    ) as [GroupId, GroupId, GroupId, GroupId];
    const create = (groupId: GroupId, rest: Partial<GroupCommand> = {}) =>
      ({
        type: "group.create",
        groupId,
        name: "Group",
        homeProjectId: projectId,
        ...rest,
      }) as GroupCommand;
    const dispatch = (name: string, commands: GroupCommand[], thread?: ThreadId) =>
      groups.dispatch(
        { commandId: CommandId.make(name), commands },
        thread === undefined
          ? { kind: "user" }
          : { kind: "thread", environmentId, threadId: thread },
      );
    const homes = Effect.map(groups.list(), (list) =>
      Object.fromEntries(list.groups.map(({ id, homeProfileId }) => [id.slice(-1), homeProfileId])),
    );
    const mine = yield* start("mine", { homeProfileId: personal });
    yield* dispatch("arc", [
      create(arc, { kind: "initiative", homeProfileId: personal }),
      create(goal, { kind: "goal", parentId: arc }),
    ]);
    yield* dispatch("folder", [create(folder, { homeProfileId: work }), create(inner)], mine);
    assert.deepEqual(yield* homes, {
      1: personal,
      2: undefined,
      3: personal,
      4: personal,
    });

    // A thread that starts in a goal goes with the arc, wherever the user is.
    const inGoal = yield* start("in-goal", { groupSource: { groupId: goal } as never });
    assert.equal(yield* homeOf(inGoal), personal);

    // Inside a folder the folder says it. Outside again, what was in it keeps the profile.
    yield* dispatch("nest", [{ type: "group.move", groupId: inner, parentId: folder }]);
    assert.equal((yield* homes)[4], undefined);
    yield* dispatch("delete", [{ type: "group.delete", groupId: folder }]);
    assert.equal((yield* homes)[4], personal);
  }).pipe(Effect.provide(layer)),
);
