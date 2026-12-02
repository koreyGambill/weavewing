import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  NodeId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2RuntimeRequest,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  type ProviderInteractionMode,
  RunAttemptId,
  RunId,
  type RuntimeMode,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as RaisedRuntimeModeApprovalReactor from "./RaisedRuntimeModeApprovalReactor.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";

const instanceId = ProviderInstanceId.make("codex");
const driver = ProviderDriverKind.make("codex");
const modelSelection = { instanceId, model: "gpt-5.1-codex" };
const adapter = {
  instanceId,
  driver,
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No provider process needed for mode changes"),
} as ProviderAdapter.ProviderAdapterV2["Service"];
const layerDatabase = SqlitePersistence.layerMemory;
const layerTest = RaisedRuntimeModeApprovalReactor.layer.pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      layerDatabase,
      ProjectionStore.layer.pipe(Layer.provide(layerDatabase)),
      EffectOutbox.layer.pipe(Layer.provide(layerDatabase)),
      ProviderReplayHarness.layerWithRegistry(
        { name: "raised-runtime-mode" },
        ProviderAdapterRegistry.layerFromAdapters([adapter]),
        { databaseLayer: layerDatabase, runEffectWorker: false },
      ),
    ),
  ),
);

/** A thread whose run is mid-turn, started under `startedAt`, with nothing pending yet. */
const runningThread = Effect.fn("RaisedRuntimeModeApprovalsTest.runningThread")(function* (
  name: string,
  modes: {
    readonly thread: RuntimeMode;
    readonly startedAt: RuntimeMode | undefined;
    readonly interactionMode?: ProviderInteractionMode;
  },
) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const now = yield* DateTime.now;
  const threadId = ThreadId.make(`thread:${name}`);
  const sessionId = ProviderSessionId.make(`session:${name}`);
  const providerThreadId = ProviderThreadId.make(`provider-thread:${name}`);
  const runId = RunId.make(`run:${name}`);
  const nodeId = NodeId.make(`node:${name}`);
  const attemptId = RunAttemptId.make(`attempt:${name}`);
  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make(`create-${name}`),
    threadId,
    projectId: ProjectId.make("project:raised-runtime-mode"),
    title: "Raised runtime mode",
    modelSelection,
    runtimeMode: modes.thread,
    interactionMode: modes.interactionMode ?? "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
  const seed: ReadonlyArray<OrchestrationV2DomainEvent> = [
    {
      id: EventId.make(`${name}:session`),
      type: "provider-session.attached",
      threadId,
      occurredAt: now,
      payload: {
        id: sessionId,
        driver,
        providerInstanceId: instanceId,
        status: "running",
        cwd: "/repo",
        model: modelSelection.model,
        capabilities: CodexProviderCapabilitiesV2,
        createdAt: now,
        updatedAt: now,
        lastError: null,
      },
    },
    {
      id: EventId.make(`${name}:provider-thread`),
      type: "provider-thread.updated",
      threadId,
      occurredAt: now,
      payload: {
        id: providerThreadId,
        driver,
        providerInstanceId: instanceId,
        providerSessionId: sessionId,
        appThreadId: threadId,
        ownerNodeId: null,
        nativeThreadRef: { driver, nativeId: `native:${name}`, strength: "strong" },
        nativeConversationHeadRef: null,
        status: "active",
        firstRunOrdinal: 1,
        lastRunOrdinal: 1,
        handoffIds: [],
        forkedFrom: null,
        createdAt: now,
        updatedAt: now,
      },
    },
    {
      id: EventId.make(`${name}:run`),
      type: "run.created",
      threadId,
      occurredAt: now,
      payload: {
        id: runId,
        threadId,
        ordinal: 1,
        providerInstanceId: instanceId,
        modelSelection,
        providerThreadId,
        userMessageId: MessageId.make(`message:${name}`),
        rootNodeId: nodeId,
        activeAttemptId: attemptId,
        status: "running",
        requestedAt: now,
        startedAt: now,
        completedAt: null,
        checkpointId: null,
        contextHandoffId: null,
        ...(modes.startedAt === undefined ? {} : { runtimeMode: modes.startedAt }),
      },
    },
    {
      id: EventId.make(`${name}:node`),
      type: "node.updated",
      threadId,
      runId,
      nodeId,
      occurredAt: now,
      payload: {
        id: nodeId,
        threadId,
        runId,
        parentNodeId: null,
        rootNodeId: nodeId,
        kind: "root_turn",
        status: "running",
        countsForRun: true,
        providerThreadId,
        providerTurnId: ProviderTurnId.make(`provider-turn:${name}`),
        nativeItemRef: null,
        runtimeRequestId: null,
        checkpointScopeId: null,
        startedAt: now,
        completedAt: null,
      },
    },
    {
      id: EventId.make(`${name}:turn`),
      type: "provider-turn.updated",
      threadId,
      runId,
      occurredAt: now,
      payload: {
        id: ProviderTurnId.make(`provider-turn:${name}`),
        providerThreadId,
        nodeId,
        runAttemptId: attemptId,
        nativeTurnRef: { driver, nativeId: `native-turn:${name}`, strength: "strong" },
        ordinal: 1,
        status: "running",
        startedAt: now,
        completedAt: null,
      },
    },
  ];
  for (const event of seed) yield* projections.apply(event);

  const ask = Effect.fn("RaisedRuntimeModeApprovalsTest.ask")(function* (
    id: string,
    kind: OrchestrationV2RuntimeRequest["kind"],
  ) {
    const event: OrchestrationV2DomainEvent = {
      id: EventId.make(`${name}:request:${id}`),
      type: "runtime-request.updated",
      threadId,
      nodeId,
      occurredAt: now,
      payload: {
        id: RuntimeRequestId.make(`request:${name}:${id}`),
        nodeId,
        providerTurnId: ProviderTurnId.make(`provider-turn:${name}`),
        nativeRequestRef: null,
        kind,
        status: "pending",
        responseCapability: { type: "live", providerSessionId: sessionId },
        createdAt: now,
        resolvedAt: null,
      },
    };
    yield* projections.apply(event);
    return event;
  });
  const setMode = (runtimeMode: RuntimeMode) =>
    orchestrator.dispatch({
      type: "thread.runtime-mode.set",
      commandId: CommandId.make(`${name}:mode:${runtimeMode}`),
      threadId,
      runtimeMode,
    });
  const decisionOf = (id: string) =>
    projections
      .getRuntimeRequest(threadId, RuntimeRequestId.make(`request:${name}:${id}`))
      .pipe(Effect.map((request) => [request?.status, request?.decision] as const));
  return { ask, setMode, decisionOf };
});

it.effect("raising a running turn to full access approves its pending and later requests", () =>
  Effect.gen(function* () {
    const reactor = yield* RaisedRuntimeModeApprovalReactor.RaisedRuntimeModeApprovalReactor;
    const outbox = yield* EffectOutbox.EffectOutboxV2;
    const turn = yield* runningThread("raise", {
      thread: "approval-required",
      startedAt: "approval-required",
    });
    yield* turn.ask("pending", "command");
    yield* turn.setMode("full-access");

    assert.deepEqual(yield* turn.decisionOf("pending"), ["resolved", "accept"]);
    assert.include(
      (yield* outbox.listByCommandId(CommandId.make("raise:mode:full-access"))).map(
        (effect) => effect.request.type,
      ),
      "runtime-request.respond",
    );

    // The provider still runs under its starting mode, so it keeps asking until the turn ends.
    const later = yield* turn.ask("later", "command");
    yield* reactor.handle(later);
    assert.deepEqual(yield* turn.decisionOf("later"), ["resolved", "accept"]);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("raising to auto-accept-edits approves file changes and keeps asking for commands", () =>
  Effect.gen(function* () {
    const turn = yield* runningThread("edits", {
      thread: "approval-required",
      startedAt: "approval-required",
    });
    yield* turn.ask("edit", "file-change");
    yield* turn.ask("command", "command");
    yield* turn.setMode("auto-accept-edits");

    assert.deepEqual(yield* turn.decisionOf("edit"), ["resolved", "accept"]);
    assert.deepEqual(yield* turn.decisionOf("command"), ["pending", undefined]);
  }).pipe(Effect.provide(layerTest)),
);

it.effect.each([
  { name: "narrowed", thread: "full-access", startedAt: "full-access", to: "approval-required" },
  { name: "unrecorded", thread: "approval-required", startedAt: undefined, to: "full-access" },
  { name: "plan", thread: "approval-required", startedAt: "approval-required", to: "full-access" },
] as const)("approves nothing when the run is $name", ({ name, thread, startedAt, to }) =>
  Effect.gen(function* () {
    const reactor = yield* RaisedRuntimeModeApprovalReactor.RaisedRuntimeModeApprovalReactor;
    const turn = yield* runningThread(name, {
      thread,
      startedAt,
      ...(name === "plan" ? { interactionMode: "plan" as const } : {}),
    });
    yield* turn.ask("pending", "command");
    yield* turn.setMode(to);
    yield* reactor.handle(yield* turn.ask("later", "file-change"));

    assert.deepEqual(yield* turn.decisionOf("pending"), ["pending", undefined]);
    assert.deepEqual(yield* turn.decisionOf("later"), ["pending", undefined]);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("leaves questions and elicitations for the user under full access", () =>
  Effect.gen(function* () {
    const reactor = yield* RaisedRuntimeModeApprovalReactor.RaisedRuntimeModeApprovalReactor;
    const turn = yield* runningThread("questions", {
      thread: "approval-required",
      startedAt: "approval-required",
    });
    yield* turn.ask("question", "user_input");
    yield* turn.setMode("full-access");
    yield* reactor.handle(yield* turn.ask("elicitation", "mcp-elicitation"));

    assert.deepEqual(yield* turn.decisionOf("question"), ["pending", undefined]);
    assert.deepEqual(yield* turn.decisionOf("elicitation"), ["pending", undefined]);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("asks the running provider to apply a changed mode live", () =>
  Effect.gen(function* () {
    const outbox = yield* EffectOutbox.EffectOutboxV2;
    const turn = yield* runningThread("live", {
      thread: "full-access",
      startedAt: "full-access",
    });
    yield* turn.setMode("approval-required");

    assert.deepEqual(
      (yield* outbox.listByCommandId(CommandId.make("live:mode:approval-required"))).map(
        (effect) => effect.request,
      ),
      [
        {
          type: "provider-session.apply-runtime-mode",
          providerSessionId: ProviderSessionId.make("session:live"),
          providerThreadId: ProviderThreadId.make("provider-thread:live"),
          runtimeMode: "approval-required",
        },
      ],
    );
  }).pipe(Effect.provide(layerTest)),
);
