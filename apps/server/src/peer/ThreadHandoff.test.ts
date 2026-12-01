import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  EventId,
  MessageId,
  NodeId,
  OrchestratorMcpFailure,
  type OrchestrationV2Run,
  type OrchestrationV2ServerCommand,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  ThreadTransferTarget,
  type ServerProvider,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as EventStore from "../orchestration-v2/EventStore.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as PeerLinks from "./PeerLinks.ts";
import * as PeerMcpClient from "./PeerMcpClient.ts";
import * as ThreadHandoff from "./ThreadHandoff.ts";

const now = "2026-11-30T10:00:00.000Z";
const provider = ProviderInstanceId.make("codex");
const project = {
  id: ProjectId.make("example"),
  title: "Example",
  workspaceRoot: "/example",
  defaultModelSelection: { instanceId: provider, model: "gpt-5.4" },
  scripts: [],
  createdAt: now,
  updatedAt: now,
  deletedAt: null,
};
const source = {
  environmentId: EnvironmentId.make("laptop"),
  threadId: ThreadId.make("original"),
  title: "Thread from laptop",
};
const origin = {
  sessionId: "laptop-session",
  label: "Laptop",
  access: "approval-required",
} as const;
const input = {
  projectId: project.id,
  title: source.title,
  messages: [
    { role: "user", text: "Check the migration", createdAt: now },
    { role: "assistant", text: "The upgrade preserves history.", createdAt: now },
  ],
} as const;

type ThreadManagementMocks = Partial<
  Pick<ThreadManagement.ThreadManagementService["Service"], "dispatch" | "forceStopThread">
>;

const layerFor = (options?: {
  readonly threads: (sink: EventSink.EventSinkV2["Service"]) => ThreadManagementMocks;
  readonly call: PeerMcpClient.PeerMcpClient["Service"]["call"];
}) =>
  ThreadHandoff.layer.pipe(
    Layer.provide(
      Layer.unwrap(
        Effect.gen(function* () {
          const projections = yield* ProjectionStore.ProjectionStoreV2;
          const sink = yield* EventSink.EventSinkV2;
          return Layer.mock(ThreadManagement.ThreadManagementService)({
            getThreadShell: (id) => projections.getThreadShell(id).pipe(Effect.orDie),
            getThreadSnapshot: (id) => projections.getThreadSnapshot(id).pipe(Effect.orDie),
            ensureLegacyTranscript: () => Effect.void,
            ...options?.threads(sink),
          });
        }),
      ),
    ),
    Layer.provideMerge(EventSink.layer),
    Layer.provideMerge(Layer.merge(EventStore.layer, ProjectionStore.layer)),
    Layer.provide(Sqlite.layerMemory),
    Layer.provide(NodeCrypto.layer),
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ServerEnvironment.ServerEnvironment)({
          getEnvironmentId: Effect.succeed(EnvironmentId.make("desktop")),
        }),
        Layer.mock(ProjectService.ProjectService)({
          getById: () => Effect.succeedSome(project),
        }),
        Layer.mock(RepositoryIdentityResolver.RepositoryIdentityResolver)({}),
        Layer.mock(PeerLinks.PeerLinks)({
          enabled: Effect.succeed(true),
          get: () =>
            Effect.succeedSome({
              environmentId: source.environmentId,
              label: origin.label,
              urls: [],
              access: origin.access,
              linkedAt: DateTime.makeUnsafe(now),
              expiresAt: DateTime.makeUnsafe(now),
              lastReachedAt: null,
              lastError: null,
            }),
        }),
        Layer.mock(PeerMcpClient.PeerMcpClient)(options ? { call: options.call } : {}),
        Layer.mock(Orchestrator.OrchestratorV2)({
          getTranscriptByteFloor: () => Effect.succeed(0),
        }),
        Layer.mock(ServerSettings.ServerSettingsService)({
          getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
        }),
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          getProviders: Effect.succeed([
            {
              instanceId: provider,
              enabled: true,
              installed: true,
              auth: { status: "authenticated" },
            } as ServerProvider,
          ]),
        }),
      ),
    ),
  );

it.effect("imports portable dialogue once and fences retries to the sending link", () =>
  Effect.gen(function* () {
    const handoff = yield* ThreadHandoff.ThreadHandoff;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const first = yield* handoff.receive(input, source, origin, "plan");
    const retry = yield* handoff.receive(input, source, origin, "plan");
    expect(retry).toEqual(first);

    const projection = yield* projections.getThreadProjection(first.targetThreadId);
    expect(projection.thread).toMatchObject({
      continuedFrom: { ...source, environmentLabel: origin.label },
      linkOrigin: origin,
      historyOrigin: "v1_import",
      activeProviderThreadId: null,
      runtimeMode: "approval-required",
      interactionMode: "plan",
    });
    expect(projection.visibleTurnItems.map(({ item }) => item)).toMatchObject([
      { type: "user_message", text: input.messages[0].text, runId: null },
      { type: "assistant_message", text: input.messages[1].text, runId: null },
    ]);
    expect(projection.runs).toEqual([]);
    expect(yield* projections.getThreadShell(first.targetThreadId)).toMatchObject({
      continuedFrom: { ...source, environmentLabel: origin.label },
    });

    const otherLink = yield* handoff
      .receive(input, source, { ...origin, sessionId: "other" }, "plan")
      .pipe(Effect.flip);
    expect(otherLink.code).toBe("invalid_request");
  }).pipe(Effect.provide(layerFor())),
);

it.effect("archives only after the linked server accepts the conversation", () => {
  const archives: OrchestrationV2ServerCommand[] = [];
  let reachable = false;
  const remoteThread = ThreadId.make("arrived");
  const layer = layerFor({
    threads: () => ({
      dispatch: (command) =>
        Effect.sync(() => {
          archives.push(command);
          return { sequence: 1, storedEvents: [] };
        }),
    }),
    call: (request) =>
      Effect.gen(function* () {
        expect(request.tool).toBe("t3_thread_transfer");
        expect(request.arguments).toMatchObject({
          projectId: project.id,
          action: "handoff",
          conversation: { title: source.title, messages: input.messages },
        });
        expect(archives).toEqual([]);
        if (!reachable)
          return yield* new OrchestratorMcpFailure({
            code: "orchestration_error",
            message: "Destination unavailable.",
          });
        expect(request.success).toBe(ThreadTransferTarget);
        return { sequence: 1, targetThreadId: remoteThread } as typeof request.success.Type;
      }),
  });
  return Effect.gen(function* () {
    const handoff = yield* ThreadHandoff.ThreadHandoff;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const { targetThreadId: threadId } = yield* handoff.receive(input, source, origin, "plan");
    const { snapshotSequence } = yield* projections.getThreadSnapshot(threadId);
    const request = { threadId, destination: source.environmentId, projectId: project.id };
    expect((yield* handoff.move(request).pipe(Effect.flip)).message).toBe(
      "Destination unavailable.",
    );
    expect(archives).toEqual([]);

    reachable = true;
    expect(yield* handoff.move(request)).toEqual({
      sequence: 1,
      targetThreadId: remoteThread,
      continuation: {
        environmentId: source.environmentId,
        environmentLabel: origin.label,
        threadId: remoteThread,
        sourceArchived: true,
      },
    });
    expect(archives).toMatchObject([
      {
        type: "thread.archive",
        threadId,
        handoff: {
          snapshotSequence,
          target: { environmentId: source.environmentId, threadId: remoteThread },
        },
      },
    ]);
  }).pipe(Effect.provide(layer));
});

const runningRun = (threadId: ThreadId): OrchestrationV2Run => ({
  id: RunId.make(`run:${threadId}`),
  threadId,
  ordinal: 1,
  providerInstanceId: provider,
  modelSelection: { instanceId: provider, model: "gpt-5.4" },
  providerThreadId: null,
  userMessageId: MessageId.make(`message:${threadId}`),
  rootNodeId: NodeId.make(`node:${threadId}`),
  activeAttemptId: null,
  status: "running",
  requestedAt: DateTime.makeUnsafe(now),
  startedAt: DateTime.makeUnsafe(now),
  completedAt: null,
  checkpointId: null,
  contextHandoffId: null,
});

const writeRun = (sink: EventSink.EventSinkV2["Service"], run: OrchestrationV2Run) =>
  sink
    .write({
      events: [
        {
          id: EventId.make(`${run.id}:${run.status}`),
          type: run.status === "running" ? "run.created" : "run.updated",
          threadId: run.threadId,
          runId: run.id,
          nodeId: run.rootNodeId ?? undefined,
          providerInstanceId: provider,
          occurredAt: DateTime.makeUnsafe(now),
          payload: run,
        },
      ],
    })
    .pipe(Effect.orDie);

const interrupt = (sink: EventSink.EventSinkV2["Service"], threadId: ThreadId) =>
  writeRun(sink, {
    ...runningRun(threadId),
    status: "interrupted",
    completedAt: DateTime.makeUnsafe(now),
  });

/** Hands off a received thread with a running turn; `stops` says which stop settles it. */
const stopFirstScenario = (stops: "stop" | "force-stop" | "neither") => {
  const commands: OrchestrationV2ServerCommand[] = [];
  const forceStops: ThreadId[] = [];
  const peerCalls: string[] = [];
  const remoteThread = ThreadId.make("arrived");
  const stopRequested = Deferred.makeUnsafe<void>();
  const layer = layerFor({
    threads: (sink) => ({
      dispatch: (command) =>
        Effect.gen(function* () {
          commands.push(command);
          if (command.type === "thread.stop") {
            if (stops === "stop") yield* interrupt(sink, command.threadId);
            yield* Deferred.succeed(stopRequested, undefined);
          }
          return { sequence: 1, storedEvents: [] };
        }),
      forceStopThread: ({ threadId }) =>
        Effect.gen(function* () {
          forceStops.push(threadId);
          if (stops === "force-stop") yield* interrupt(sink, threadId);
          return { outcome: "killed", sharedWithThreadIds: [] } as const;
        }),
    }),
    call: (request) =>
      Effect.sync(() => {
        peerCalls.push(request.tool);
        return { sequence: 1, targetThreadId: remoteThread } as typeof request.success.Type;
      }),
  });
  return { commands, forceStops, peerCalls, remoteThread, stopRequested, layer };
};

const receiveBusyThread = Effect.gen(function* () {
  const handoff = yield* ThreadHandoff.ThreadHandoff;
  const sink = yield* EventSink.EventSinkV2;
  const { targetThreadId: threadId } = yield* handoff.receive(input, source, origin, "plan");
  yield* writeRun(sink, runningRun(threadId));
  return { handoff, threadId };
});

it.effect("stops a busy thread before handing it off only when asked", () => {
  const scenario = stopFirstScenario("stop");
  return Effect.gen(function* () {
    const { handoff, threadId } = yield* receiveBusyThread;
    const request = { threadId, destination: source.environmentId, projectId: project.id };

    const refusal = yield* handoff.move(request).pipe(Effect.flip);
    expect(refusal.message).toBe(
      "Wait for the thread and its background work to finish before continuing it elsewhere.",
    );
    expect(scenario.commands).toEqual([]);

    const moved = yield* handoff.move({ ...request, stopFirst: true });
    expect(moved.continuation).toMatchObject({
      threadId: scenario.remoteThread,
      sourceArchived: true,
    });
    expect(scenario.commands.map(({ type }) => type)).toEqual(["thread.stop", "thread.archive"]);
    expect(scenario.forceStops).toEqual([]);
  }).pipe(Effect.provide(scenario.layer));
});

it.effect("force stops a thread that Stop does not settle, then hands it off", () => {
  const scenario = stopFirstScenario("force-stop");
  return Effect.gen(function* () {
    const { handoff, threadId } = yield* receiveBusyThread;
    const moving = yield* handoff
      .move({ threadId, destination: source.environmentId, stopFirst: true, projectId: project.id })
      .pipe(Effect.forkChild);
    yield* Deferred.await(scenario.stopRequested);
    yield* TestClock.adjust("10 seconds");

    const moved = yield* Fiber.join(moving);
    expect(moved.continuation?.sourceArchived).toBe(true);
    expect(scenario.forceStops).toEqual([threadId]);
    expect(scenario.commands.map(({ type }) => type)).toEqual(["thread.stop", "thread.archive"]);
  }).pipe(Effect.provide(scenario.layer));
});

it.effect("keeps a thread here when neither Stop nor Force stop settles it", () => {
  const scenario = stopFirstScenario("neither");
  return Effect.gen(function* () {
    const { handoff, threadId } = yield* receiveBusyThread;
    const moving = yield* handoff
      .move({ threadId, destination: source.environmentId, stopFirst: true, projectId: project.id })
      .pipe(Effect.forkChild);
    yield* Deferred.await(scenario.stopRequested);
    yield* TestClock.adjust("20 seconds");

    const failure = yield* Fiber.join(moving).pipe(Effect.flip);
    expect(failure.message).toBe("The thread did not stop, so it stays here. Try again.");
    expect(scenario.forceStops).toEqual([threadId]);
    expect(scenario.commands.map(({ type }) => type)).toEqual(["thread.stop"]);
    expect(scenario.peerCalls).toEqual([]);
  }).pipe(Effect.provide(scenario.layer));
});
