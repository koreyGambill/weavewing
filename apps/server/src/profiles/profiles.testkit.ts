import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import type * as ProviderAdapter from "@weave/provider-core/server/ProviderAdapter";
import {
  CommandId,
  EnvironmentId,
  EventId,
  ProfileId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationV2Command,
} from "@weave/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import { McpInvocationContext } from "../mcp/McpInvocationContext.ts";
import * as Notifications from "../notifications/NotificationService.ts";
import { CodexProviderCapabilitiesV2 } from "../orchestration-v2/Adapters/CodexAdapterV2.ts";
import { EventSinkV2 } from "../orchestration-v2/EventSink.ts";
import * as Groups from "../orchestration-v2/groups/GroupService.ts";
import { OrchestratorV2 } from "../orchestration-v2/Orchestrator.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "../orchestration-v2/testkit/ProviderReplayHarness.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import { unattributed } from "./wordsOf.testkit.ts";
import { TicketTracker } from "../ticketTracker/TicketTracker.ts";

export const environmentId = EnvironmentId.make("environment:replay");
export const projectId = ProjectId.make("project");
export const instanceId = ProviderInstanceId.make("codex");
export const modelSelection = { instanceId, model: "test-model" };
export const work = ProfileId.make("profile-first");
export const personal = ProfileId.make("profile-second");
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No provider process needed for these commands"),
} as ProviderAdapter.ProviderAdapterV2["Service"];
const database = SqlitePersistence.layerMemory;
export const layer = Groups.layer.pipe(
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

export const setUp = Effect.gen(function* () {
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
export const start = Effect.fn("homesTest.start")(function* (
  id: string,
  rest: Partial<Create> = {},
) {
  const threadId = ThreadId.make(id);
  yield* (yield* OrchestratorV2).dispatch(
    unattributed({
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
    }),
  );
  return threadId;
});
/** Runs work as an agent of `thread`, or as a program that signs in with `postingIdentity`. */
export const as = (caller: { readonly thread?: ThreadId; readonly postingIdentity?: string }) =>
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
