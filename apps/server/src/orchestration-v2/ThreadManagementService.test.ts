import { expect, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  NodeId,
  type OrchestrationV2Command,
  type OrchestrationV2Run,
  type OrchestrationV2ProviderThread,
  ProviderThreadId,
  ProviderDriverKind,
  ProviderSessionId,
  type OrchestrationV2StoredEvent,
  type OrchestrationV2ThreadProjection,
  ProjectId,
  ProviderInstanceId,
  RunId,
  RuntimeRequestId,
  ThreadId,
} from "@weave/contracts";
import * as Deferred from "effect/Deferred";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Option from "effect/Option";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { AgentScope } from "@weave/shared/AgentScope";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as CommandReceiptStore from "./CommandReceiptStore.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as ProviderAdapter from "@weave/provider-core/server/ProviderAdapter";
import * as ThreadManagementService from "./ThreadManagementService.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";
import * as LegacyV1ThreadImporter from "./legacy/LegacyV1ThreadImporter.ts";
import { unattributed } from "../profiles/wordsOf.testkit.ts";
import {
  ThreadWorktreeRestore,
  WorktreeRecreateError,
} from "../workspace/restoreMissingWorktree.ts";

it("stamps authoritative provenance on commands that create threads or messages", () => {
  const command: OrchestrationV2Command = {
    type: "thread.create",
    createdBy: "agent",
    creationSource: "mcp",
    commandId: CommandId.make("command:thread-management:create"),
    threadId: ThreadId.make("thread:thread-management:create"),
    projectId: ProjectId.make("project:thread-management"),
    title: "Thread management",
    modelSelection: {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5-codex",
    },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    developmentEnvironment: {
      xwingEnvironmentId: "forged",
      repositorySource: "/repo",
      checkoutPath: "/checkout",
      number: null,
      name: "Forged binding",
    },
    linkOrigin: { sessionId: "forged", label: "Somewhere else" },
    delegatedFrom: {
      environmentId: EnvironmentId.make("environment:elsewhere"),
      threadId: ThreadId.make("thread:elsewhere"),
      title: "Somewhere else",
    },
    // A client's message goes through intake; only the server folds one into the creation.
    initialMessage: {
      messageId: MessageId.make("message:thread-management:forged"),
      origin: { kind: "user" as const },
      text: "Forged",
      attachments: [],
    },
  };

  const stamped = ThreadManagementService.withCreationProvenance(command, {
    createdBy: "user",
    creationSource: "web",
  });
  expect(stamped).toMatchObject({
    createdBy: "user",
    creationSource: "web",
  });
  expect(stamped).not.toHaveProperty("linkOrigin");
  expect(stamped).not.toHaveProperty("delegatedFrom");
  expect(stamped).not.toHaveProperty("developmentEnvironment");
  expect(
    ThreadManagementService.withCreationProvenance(
      {
        type: "message.dispatch",
        origin: { kind: "user" as const },
        commandId: CommandId.make("command:forged-reply"),
        threadId: ThreadId.make("thread:thread-management:create"),
        messageId: MessageId.make("message:forged-reply"),
        senderThreadId: ThreadId.make("thread:forged-sender"),
        replyRequested: true,
        idleCheckin: true,
        text: "forged reply",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "agent",
        creationSource: "mcp",
      },
      { createdBy: "user", creationSource: "web" },
    ),
  ).not.toHaveProperty("replyRequested");
  for (const createdBy of ["user", "agent"] as const)
    expect(
      ThreadManagementService.withCreationProvenance(
        {
          type: "thread.stop",
          commandId: CommandId.make("command:thread-management:stop"),
          threadId: ThreadId.make("thread:thread-management:create"),
          byUser: createdBy === "agent",
          byUserAt: DateTime.makeUnsafe(0),
        },
        { createdBy, creationSource: "web" },
      ),
    ).toEqual({
      type: "thread.stop",
      commandId: "command:thread-management:stop",
      threadId: "thread:thread-management:create",
      byUser: createdBy === "user",
    });
  expect(
    ThreadManagementService.withCreationProvenance(
      {
        type: "thread.metadata.update",
        commandId: CommandId.make("command:thread-management:metadata"),
        threadId: ThreadId.make("thread:thread-management:create"),
        worktreePath: "/elsewhere",
        workspaceChange: "agent-handoff",
      },
      { createdBy: "user", creationSource: "web" },
    ),
  ).not.toHaveProperty("workspaceChange");
  expect(
    ThreadManagementService.withCreationProvenance(
      {
        type: "thread.tag.set",
        commandId: CommandId.make("command:thread-management:tag"),
        threadId: ThreadId.make("thread:thread-management:create"),
        tag: "bug",
        tagged: true,
        byAgent: {},
      },
      { createdBy: "user", creationSource: "web" },
    ),
  ).not.toHaveProperty("byAgent");
  expect(
    ThreadManagementService.withCreationProvenance(
      {
        type: "runtime-request.respond",
        commandId: CommandId.make("command:thread-management:decline"),
        threadId: ThreadId.make("thread:thread-management:create"),
        requestId: RuntimeRequestId.make("request:thread-management"),
        decision: "decline",
        byUser: true,
      },
      { createdBy: "agent", creationSource: "mcp" },
    ),
  ).toMatchObject({ byUser: false });
  const approve = {
    type: "runtime-request.respond" as const,
    commandId: CommandId.make("command:thread-management:approve"),
    threadId: ThreadId.make("thread:thread-management:create"),
    requestId: RuntimeRequestId.make("request:thread-management"),
    decision: "accept" as const,
    byUser: true,
  };
  expect(ThreadManagementService.asClientCommand(approve, true)).toMatchObject({ byUser: true });
  // A program's token does not make its answer the user's, whatever the command claims.
  expect(ThreadManagementService.asClientCommand(approve, false)).toMatchObject({ byUser: false });
  expect(
    ThreadManagementService.withCreationProvenance(
      {
        type: "delegated_task.request",
        commandId: CommandId.make("command:forged-checkout"),
        parentThreadId: ThreadId.make("thread:thread-management:create"),
        parentRunId: RunId.make("run:forged-checkout"),
        parentNodeId: NodeId.make("node:forged-checkout"),
        task: "Work in someone else's checkout",
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "test" },
        runtimeMode: "full-access",
        interactionMode: "default",
        workspaceStrategy: { type: "existing_worktree", worktreePath: "/elsewhere" },
        developmentEnvironment: {
          xwingEnvironmentId: "c0ffee0123456789",
          repositorySource: "/elsewhere",
          checkoutPath: "/elsewhere",
          number: null,
          name: "Not this client's to bind",
        },
        createdBy: "agent",
        creationSource: "mcp",
      },
      { createdBy: "user", creationSource: "web" },
    ),
  ).not.toHaveProperty("developmentEnvironment");
  expect(stamped).not.toHaveProperty("initialMessage");
});

const layerReceiptsTest = CommandReceiptStore.layer.pipe(
  Layer.provide(SqlitePersistence.layerMemory),
);

const layerDispatchChokepointTest =
  (settingsLayer: ReturnType<typeof ServerSettings.layerTest>) => (dispatched: Array<string>) =>
    ThreadManagementService.layer.pipe(
      Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
      Layer.provide(
        Layer.mock(Orchestrator.OrchestratorV2)({
          getThreadRecords: () =>
            Effect.succeed({
              thread: {
                id: ThreadId.make("thread:thread-management:chokepoint"),
                projectId: ProjectId.make("project:thread-management:chokepoint"),
                deletedAt: null,
                modelSelection: {
                  instanceId: ProviderInstanceId.make("codex_work"),
                  model: "test",
                },
              },
            } as unknown as OrchestrationV2ThreadProjection),
          dispatch: (command) =>
            Effect.sync(() => {
              dispatched.push(command.type);
              return { sequence: 1, storedEvents: [] } as never;
            }),
        }),
      ),
      Layer.provide(settingsLayer),
      Layer.provideMerge(layerReceiptsTest),
    );

it.effect(
  "the dispatch chokepoint refuses a continuation message.dispatch on a project-disabled instance before reaching the orchestrator",
  () => {
    const projectId = ProjectId.make("project:thread-management:chokepoint");
    const threadId = ThreadId.make("thread:thread-management:chokepoint");
    const instanceId = ProviderInstanceId.make("codex_work");
    const commandId = CommandId.make("command:thread-management:chokepoint-disabled");
    const dispatched: Array<string> = [];
    const layerTest = layerDispatchChokepointTest(
      ServerSettings.layerTest({
        providerInstances: { [instanceId]: { driver: "codex", enabled: true } },
        projectSettingsOverrides: {
          [projectId]: { providerInstances: { [instanceId]: { enabled: false } } },
        },
      }),
    )(dispatched);

    return Effect.gen(function* () {
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const error = yield* Effect.flip(
        threads.dispatch(
          unattributed({
            type: "message.dispatch",
            origin: { kind: "user" as const },
            commandId,
            threadId,
            messageId: MessageId.make("message:thread-management:chokepoint-disabled"),
            text: "Background task completed.",
            attachments: [],
            dispatchMode: { type: "queue_after_active" },
            createdBy: "agent",
            creationSource: "server",
          }),
        ),
      );

      expect(error).toBeInstanceOf(
        ThreadManagementService.ThreadManagementProviderInstanceDisabledError,
      );
      expect(error).toMatchObject({ projectId, instanceId });
      expect(dispatched).toEqual([]);
    }).pipe(Effect.provide(layerTest));
  },
);

it.effect("gives each tool override change its own command id within one clock tick", () => {
  const threadId = ThreadId.make("thread:thread-management:tool-overrides");
  const commandIds: Array<string> = [];
  const layerTest = ThreadManagementService.layer.pipe(
    Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
    Layer.provide(
      Layer.mock(Orchestrator.OrchestratorV2)({
        dispatch: (command) =>
          Effect.sync(() => {
            commandIds.push(command.commandId);
            return { sequence: commandIds.length, storedEvents: [] } as never;
          }),
      }),
    ),
    Layer.provide(ServerSettings.layerTest({})),
    Layer.provideMerge(layerReceiptsTest),
  );
  return Effect.gen(function* () {
    const threads = yield* ThreadManagementService.ThreadManagementService;
    // The test clock stands still, so both calls land in the same millisecond.
    for (const claudeAiConnectors of ["on", "off"] as const) {
      yield* threads.setThreadToolOverrides({
        threadId,
        toolOverrides: { enabledBuiltinTools: [], claudeAiConnectors, omittedMcpServers: [] },
      });
    }
    expect(commandIds).toHaveLength(2);
    expect(new Set(commandIds).size).toBe(2);
  }).pipe(Effect.provide(layerTest));
});

it.effect("answers a tool change with a scheduled restart only when it detached a session", () => {
  const threadId = ThreadId.make("thread:thread-management:tool-overrides-outcome");
  const detached: Array<boolean> = [];
  const layerTest = ThreadManagementService.layer.pipe(
    Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
    Layer.provide(
      Layer.mock(Orchestrator.OrchestratorV2)({
        dispatch: () =>
          Effect.sync(
            () =>
              ({
                sequence: 1,
                storedEvents: detached.shift()
                  ? [{ event: { type: "provider-session.detached" } }]
                  : [],
              }) as never,
          ),
      }),
    ),
    Layer.provide(ServerSettings.layerTest({})),
    Layer.provideMerge(layerReceiptsTest),
  );
  return Effect.gen(function* () {
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const set = (withSession: boolean) => {
      detached.push(withSession);
      return threads.setThreadToolOverrides({
        threadId,
        toolOverrides: { enabledBuiltinTools: [], claudeAiConnectors: "on", omittedMcpServers: [] },
      });
    };
    expect(yield* set(false)).toEqual({ outcome: "stored" });
    expect(yield* set(true)).toEqual({ outcome: "restart-scheduled" });
  }).pipe(Effect.provide(layerTest));
});

it.effect(
  "a replay of an already-accepted command id dispatches despite the instance now being disabled",
  () => {
    const projectId = ProjectId.make("project:thread-management:chokepoint");
    const threadId = ThreadId.make("thread:thread-management:chokepoint");
    const instanceId = ProviderInstanceId.make("codex_work");
    const commandId = CommandId.make("command:thread-management:chokepoint-replay");
    const dispatched: Array<string> = [];
    const layerTest = layerDispatchChokepointTest(
      ServerSettings.layerTest({
        providerInstances: { [instanceId]: { driver: "codex", enabled: true } },
        projectSettingsOverrides: {
          [projectId]: { providerInstances: { [instanceId]: { enabled: false } } },
        },
      }),
    )(dispatched);

    return Effect.gen(function* () {
      const receipts = yield* CommandReceiptStore.CommandReceiptStoreV2;
      yield* receipts.insertIfAbsent({
        commandId,
        threadId,
        commandType: "message.dispatch",
        acceptedAt: yield* DateTime.now,
        resultSequence: 1,
        status: "accepted",
        error: null,
      });

      const threads = yield* ThreadManagementService.ThreadManagementService;
      yield* threads.dispatch(
        unattributed({
          type: "message.dispatch",
          origin: { kind: "user" as const },
          commandId,
          threadId,
          messageId: MessageId.make("message:thread-management:chokepoint-replay"),
          text: "Background task completed.",
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
          createdBy: "agent",
          creationSource: "server",
        }),
      );

      expect(dispatched).toEqual(["message.dispatch"]);
    }).pipe(Effect.provide(layerTest));
  },
);

it.effect.each([
  { label: "fails a send that starts a turn", running: false },
  { label: "still steers a running turn", running: true },
])("sendToThread with a missing worktree that cannot be recreated $label", ({ running }) => {
  const projectId = ProjectId.make("project:thread-management:worktree-gone");
  const threadId = ThreadId.make("thread:thread-management:worktree-gone");
  const dispatched: Array<string> = [];
  const layerTest = ThreadManagementService.layerWithLegacyImporter.pipe(
    Layer.provide(
      Layer.succeed(ThreadWorktreeRestore, {
        restore: () =>
          Effect.fail(
            new WorktreeRecreateError({
              worktreePath: "/worktrees/gone",
              branch: "weave/gone",
              cause: new Error("branch_checked_out_in_worktree"),
            }),
          ),
      }),
    ),
    Layer.provide(
      Layer.mock(LegacyV1ThreadImporter.LegacyV1ThreadImporter)({
        ensureTranscript: () => Effect.succeed({ importedThreadCount: 0, importedMessageCount: 0 }),
      }),
    ),
    Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
    Layer.provide(
      Layer.mock(Orchestrator.OrchestratorV2)({
        getThreadRecords: () =>
          Effect.succeed({
            thread: {
              id: threadId,
              projectId,
              deletedAt: null,
              archivedAt: null,
              worktreePath: "/worktrees/gone",
              branch: "weave/gone",
              modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "test" },
            },
            runs: running
              ? [
                  {
                    id: RunId.make("run:thread-management:worktree-gone"),
                    status: "running",
                    activeAttemptId: "attempt:thread-management:worktree-gone",
                  },
                ]
              : [],
            providerTurns: running
              ? [
                  {
                    runAttemptId: "attempt:thread-management:worktree-gone",
                    status: "running",
                  },
                ]
              : [],
            messages: [],
            turnItems: [],
          } as unknown as OrchestrationV2ThreadProjection),
        dispatch: (command) =>
          Effect.sync(() => {
            dispatched.push(command.type);
            return { sequence: 1, storedEvents: [] } as never;
          }),
      }),
    ),
    Layer.provide(ServerSettings.layerTest()),
    Layer.provideMerge(layerReceiptsTest),
  );

  return Effect.gen(function* () {
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const error = yield* Effect.flip(
      threads.sendToThread({
        origin: { kind: "user" as const },
        projectId,
        threadId,
        commandId: CommandId.make("command:thread-management:worktree-gone"),
        messageId: MessageId.make("message:thread-management:worktree-gone"),
        text: "Reply with ok.",
        attachments: [],
        mode: "auto",
        createdBy: "agent",
        creationSource: "mcp",
      }),
    );
    // The mock records no message, so a dispatched send ends in the projection read.
    expect(error._tag).toBe(
      running
        ? "ThreadManagementDurableRunProjectionError"
        : "ThreadManagementWorktreeRestoreError",
    );
    expect(dispatched).toEqual(running ? ["message.dispatch"] : []);
  }).pipe(Effect.provide(layerTest));
});

it.effect.each(["restartContinuationOfRunId", "contextRewindOfRunId"] as const)(
  "waitForThread follows a continuation by %s instead of the run it goes on from",
  (link) =>
    Effect.gen(function* () {
      const projectId = ProjectId.make("project:thread-management:wait-restart");
      const threadId = ThreadId.make("thread:thread-management:wait-restart");
      const runId = RunId.make("run:thread-management:wait-restart");
      const continuationId = RunId.make("run:thread-management:wait-restart:2");
      const subscribed = yield* Deferred.make<void>();
      const events = yield* Queue.unbounded<OrchestrationV2StoredEvent>();
      let runs: Array<{
        id: RunId;
        status: OrchestrationV2Run["status"];
        restartContinuationOfRunId?: RunId;
        contextRewindOfRunId?: RunId;
      }> =
        link === "restartContinuationOfRunId"
          ? [{ id: runId, status: "cancelled" }]
          : [
              { id: runId, status: "completed" },
              { id: continuationId, status: "queued", contextRewindOfRunId: runId },
            ];
      let pending = link === "restartContinuationOfRunId";
      const stored = (sequence: number, event: object) =>
        ({ sequence, event: { threadId, ...event } }) as unknown as OrchestrationV2StoredEvent;
      const layerTest = ThreadManagementService.layer.pipe(
        Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
        Layer.provide(
          Layer.mock(Orchestrator.OrchestratorV2)({
            getThreadEventSequence: () => Effect.succeed(0),
            restartContinuationPending: (run) => Effect.succeed(pending && run.id === runId),
            awaitRestartContinuation: () => Effect.never,
            streamStoredEventsFrom: (input) =>
              input?.eventType === undefined || input?.eventType === "run.updated"
                ? Stream.fromEffect(Deferred.succeed(subscribed, undefined)).pipe(
                    Stream.drain,
                    Stream.concat(Stream.fromQueue(events)),
                  )
                : Stream.never,
            getThreadRecords: () =>
              Effect.sync(
                () =>
                  ({
                    thread: { id: threadId, projectId, deletedAt: null },
                    runs,
                  }) as unknown as OrchestrationV2ThreadProjection,
              ),
          }),
        ),
        Layer.provide(ServerSettings.layerTest()),
        Layer.provide(layerReceiptsTest),
      );
      const service = yield* ThreadManagementService.ThreadManagementService.pipe(
        Effect.provide(layerTest),
      );
      const fiber = yield* service
        .waitForThread({ projectId, threadId, runId, timeoutMs: 60 * 60 * 1_000 })
        .pipe(Effect.forkChild);
      yield* Deferred.await(subscribed);
      const continuation = { id: continuationId, [link]: runId };
      runs = [runs[0]!, { ...continuation, status: "running" }];
      pending = false;
      yield* Queue.offer(
        events,
        stored(1, { type: "run.updated", payload: { ...continuation, status: "running" } }),
      );
      runs = [runs[0]!, { ...continuation, status: "completed" }];
      yield* Queue.offer(
        events,
        stored(2, { type: "run.updated", payload: { ...continuation, status: "completed" } }),
      );
      const result = yield* Fiber.join(fiber);

      expect(result).toMatchObject({
        timedOut: false,
        run: { id: continuationId, status: "completed" },
      });
    }),
);

it.effect.each([
  { held: "by Stop", stopped: true, status: "interrupted", timedOut: false },
  { held: "for another reason", stopped: false, status: "queued", timedOut: true },
] as const)(
  "waitForThread on a rewound run whose continuation is held $held times out: $timedOut",
  ({ stopped, status, timedOut }) =>
    Effect.gen(function* () {
      const projectId = ProjectId.make("project:thread-management:wait-held");
      const threadId = ThreadId.make("thread:thread-management:wait-held");
      const runId = RunId.make("run:thread-management:wait-held");
      const continuationId = RunId.make("run:thread-management:wait-held:2");
      const layerTest = ThreadManagementService.layer.pipe(
        Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
        Layer.provide(
          Layer.mock(Orchestrator.OrchestratorV2)({
            getThreadEventSequence: () => Effect.succeed(0),
            restartContinuationPending: () => Effect.succeed(false),
            streamStoredEventsFrom: () => Stream.never,
            getThreadRecords: () =>
              Effect.succeed({
                thread: { id: threadId, projectId, deletedAt: null },
                runs: [
                  { id: runId, status: "completed" },
                  {
                    id: continuationId,
                    status: "queued",
                    queueHeld: true,
                    contextRewindOfRunId: runId,
                  },
                ],
                turnItems: stopped ? [{ type: "run_interrupt_request", runId }] : [],
              } as unknown as OrchestrationV2ThreadProjection),
          }),
        ),
        Layer.provide(ServerSettings.layerTest()),
        Layer.provide(layerReceiptsTest),
      );
      const service = yield* ThreadManagementService.ThreadManagementService.pipe(
        Effect.provide(layerTest),
      );
      const fiber = yield* service
        .waitForThread({ projectId, threadId, runId, timeoutMs: 1_000 })
        .pipe(Effect.forkChild({ startImmediately: true }));
      yield* TestClock.adjust("2 seconds");
      expect(yield* Fiber.join(fiber)).toMatchObject({
        timedOut,
        run: { id: continuationId, status },
      });
    }),
);

it.effect.each([
  "completed",
  "failed",
  "cancelled",
  "interrupted",
  "idle",
  "delivery done",
  "background drained",
  "run terminal",
  "monitor run terminal",
] as const)("waitForThread settles delegated work on %s", (settling) =>
  Effect.gen(function* () {
    const projectId = ProjectId.make("project:thread-management:wait-delegated");
    const threadId = ThreadId.make("thread:thread-management:wait-delegated");
    const runId = RunId.make("run:thread-management:wait-delegated");
    const wakeRunId = RunId.make("run:thread-management:wait-delegated:wake");
    const subscribed = yield* Deferred.make<void>();
    const initialRead = yield* Deferred.make<void>();
    const events = yield* Queue.unbounded<OrchestrationV2StoredEvent>();
    const at = (seconds: number) => DateTime.makeUnsafe(seconds * 1_000);
    const run = (id: RunId, ordinal: number, status: OrchestrationV2Run["status"], end: number) =>
      ({
        id,
        ordinal,
        status,
        startedAt: at(end - 1),
        completedAt: status === "running" ? null : at(end),
      }) as unknown as OrchestrationV2Run;
    // The run ended, but a task it delegated still runs and will wake the thread.
    let runs = [run(runId, 1, settling.endsWith("run terminal") ? "running" : "completed", 1)];
    let subagents =
      settling === "background drained" || settling.endsWith("run terminal")
        ? []
        : [
            {
              status: settling === "delivery done" ? "completed" : "running",
              completionDelivery: { state: "pending" },
            },
          ];
    let providerThreads =
      settling === "background drained"
        ? [{ pendingBackgroundTasks: [{ taskId: "fixture", kind: "command", awaited: true }] }]
        : [];
    const eventType =
      settling === "background drained"
        ? "provider-thread.updated"
        : settling.endsWith("run terminal")
          ? "run.updated"
          : "subagent.updated";
    const stored = (sequence: number, event: object) =>
      ({ sequence, event: { threadId, ...event } }) as unknown as OrchestrationV2StoredEvent;
    const layerTest = ThreadManagementService.layer.pipe(
      Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
      Layer.provide(
        Layer.mock(Orchestrator.OrchestratorV2)({
          getThreadEventSequence: () => Effect.succeed(0),
          restartContinuationPending: () => Effect.succeed(false),
          delegatedTaskResultPending: () => Effect.succeed(false),
          streamStoredEventsFrom: (input) =>
            input?.eventType === undefined || input?.eventType === eventType
              ? Stream.fromEffect(Deferred.succeed(subscribed, undefined)).pipe(
                  Stream.drain,
                  Stream.concat(Stream.fromQueue(events)),
                )
              : Stream.never,
          getThreadRecords: () =>
            Effect.sync(
              () =>
                ({
                  thread: { id: threadId, projectId, deletedAt: null },
                  runs,
                  messages:
                    settling === "monitor run terminal"
                      ? [{ runId, notification: { source: { kind: "monitor" } } }]
                      : [],
                  subagents,
                  providerThreads,
                }) as unknown as OrchestrationV2ThreadProjection,
            ).pipe(Effect.tap(() => Deferred.succeed(initialRead, undefined))),
        }),
      ),
      Layer.provide(ServerSettings.layerTest()),
      Layer.provide(layerReceiptsTest),
    );
    const service = yield* ThreadManagementService.ThreadManagementService.pipe(
      Effect.provide(layerTest),
    );
    const fiber = yield* service
      .waitForThread({
        projectId,
        threadId,
        runId,
        timeoutMs: 60 * 60 * 1_000,
        untilDelegatedWorkSettled: true,
      })
      .pipe(Effect.forkChild);
    // A wait that returns early fails below instead of hanging here.
    yield* Effect.raceFirst(Deferred.await(initialRead), Fiber.await(fiber));
    // The task finishes; its delivery wakes the thread, whose next run answers.
    subagents = [
      {
        status: settling.includes(" ") ? "completed" : settling,
        completionDelivery: { state: "delivered" },
      },
    ];
    providerThreads = [];
    runs = [run(runId, 1, "completed", 1), run(wakeRunId, 2, "completed", 3)];
    yield* Queue.offer(
      events,
      stored(1, {
        type: eventType,
        payload: {
          id: eventType === "run.updated" ? runId : undefined,
          status: settling.includes(" ") ? "completed" : settling,
          pendingBackgroundTasks: [],
        },
      }),
    );
    const result = yield* Fiber.join(fiber);

    expect(result).toMatchObject({
      timedOut: false,
      run: { id: runId, status: "completed" },
      resultRun: { id: wakeRunId, status: "completed" },
    });
  }),
);

it.effect("waitForThread settles delegated work on a thread rolled back past its only run", () =>
  Effect.gen(function* () {
    const projectId = ProjectId.make("project:thread-management:wait-rolled-back");
    const threadId = ThreadId.make("thread:thread-management:wait-rolled-back");
    const runId = RunId.make("run:thread-management:wait-rolled-back");
    const rolledBack = {
      id: runId,
      ordinal: 1,
      status: "rolled_back",
      startedAt: DateTime.makeUnsafe(0),
      completedAt: DateTime.makeUnsafe(1_000),
    } as unknown as OrchestrationV2Run;
    const layerTest = ThreadManagementService.layer.pipe(
      Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
      Layer.provide(
        Layer.mock(Orchestrator.OrchestratorV2)({
          getThreadEventSequence: () => Effect.succeed(0),
          restartContinuationPending: () => Effect.succeed(false),
          delegatedTaskResultPending: () => Effect.succeed(false),
          streamStoredEventsFrom: () => Stream.never,
          getThreadRecords: () =>
            Effect.succeed({
              thread: { id: threadId, projectId, deletedAt: null },
              runs: [rolledBack],
              messages: [],
              subagents: [],
              providerThreads: [],
            } as unknown as OrchestrationV2ThreadProjection),
        }),
      ),
      Layer.provide(ServerSettings.layerTest()),
      Layer.provide(layerReceiptsTest),
    );
    const service = yield* ThreadManagementService.ThreadManagementService.pipe(
      Effect.provide(layerTest),
    );
    const fiber = yield* service
      .waitForThread({
        projectId,
        threadId,
        runId,
        timeoutMs: 60_000,
        untilDelegatedWorkSettled: true,
      })
      .pipe(Effect.forkChild);
    // Nothing will ever run there again, so a wait still open runs out here.
    yield* TestClock.adjust(Duration.millis(60_000));
    const result = yield* Fiber.join(fiber);

    expect(result).toMatchObject({
      timedOut: false,
      run: { id: runId, status: "rolled_back" },
      resultRun: { id: runId, status: "rolled_back" },
    });
  }),
);

it.effect("waitForThread returns the cut run once its continuation is declined", () =>
  Effect.gen(function* () {
    const projectId = ProjectId.make("project:thread-management:wait-declined");
    const threadId = ThreadId.make("thread:thread-management:wait-declined");
    const runId = RunId.make("run:thread-management:wait-declined");
    const subscribed = yield* Deferred.make<void>();
    const declined = yield* Deferred.make<void>();
    let pending = true;
    const layerTest = ThreadManagementService.layer.pipe(
      Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
      Layer.provide(
        Layer.mock(Orchestrator.OrchestratorV2)({
          getThreadEventSequence: () => Effect.succeed(0),
          restartContinuationPending: () => Effect.succeed(pending),
          awaitRestartContinuation: () => Deferred.await(declined),
          streamStoredEventsFrom: (input) =>
            input?.eventType === undefined || input?.eventType === "run.updated"
              ? Stream.fromEffect(Deferred.succeed(subscribed, undefined)).pipe(
                  Stream.drain,
                  Stream.concat(Stream.never),
                )
              : Stream.never,
          getThreadRecords: () =>
            Effect.succeed({
              thread: { id: threadId, projectId, deletedAt: null },
              runs: [{ id: runId, status: "cancelled" }],
            } as unknown as OrchestrationV2ThreadProjection),
        }),
      ),
      Layer.provide(ServerSettings.layerTest()),
      Layer.provide(layerReceiptsTest),
    );
    const service = yield* ThreadManagementService.ThreadManagementService.pipe(
      Effect.provide(layerTest),
    );
    const fiber = yield* service
      .waitForThread({ projectId, threadId, runId, timeoutMs: 60 * 60 * 1_000 })
      .pipe(Effect.forkChild);
    yield* Deferred.await(subscribed);
    pending = false;
    yield* Deferred.succeed(declined, undefined);
    const result = yield* Fiber.join(fiber);

    expect(result).toMatchObject({ timedOut: false, run: { id: runId, status: "cancelled" } });
  }),
);

it.effect.each([
  "live",
  "no-match",
  "no-match-clear",
  "no-session",
  "unsupported-runtime",
] as const)(
  "marks background work awaited on the thread's active provider thread with state %s",
  (state) =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("thread:background-wait");
      const providerThreadId = ProviderThreadId.make("provider-thread:background-wait");
      const providerSessionId = ProviderSessionId.make("provider-session:background-wait");
      const driver = ProviderDriverKind.make("claudeAgent");
      const now = yield* DateTime.now;
      const providerThread: OrchestrationV2ProviderThread = {
        id: providerThreadId,
        driver,
        providerInstanceId: ProviderInstanceId.make("claudeAgent"),
        providerSessionId,
        appThreadId: threadId,
        ownerNodeId: null,
        nativeThreadRef: { driver, nativeId: "native-thread", strength: "strong" },
        nativeConversationHeadRef: null,
        status: "idle",
        firstRunOrdinal: 1,
        lastRunOrdinal: 1,
        handoffIds: [],
        forkedFrom: null,
        pendingBackgroundTasks: [{ taskId: "tests", kind: "command" }],
        contextUsage: null,
        nativeMetadata: null,
        createdAt: now,
        updatedAt: now,
      };
      const calls: Array<{ providerThreadId: ProviderThreadId; awaited: boolean }> = [];
      const runtime = {
        driver,
        providerSessionId,
        ...(state === "unsupported-runtime"
          ? {}
          : {
              awaitBackgroundTasks: (input: {
                readonly providerThread: OrchestrationV2ProviderThread;
                readonly taskIds: ReadonlyArray<string>;
                readonly awaited: boolean;
              }) =>
                Effect.sync(() => {
                  calls.push({
                    providerThreadId: input.providerThread.id,
                    awaited: input.awaited,
                  });
                  return { matched: input.taskIds.filter((taskId) => taskId === "tests") };
                }),
            }),
      } as unknown as ProviderAdapter.ProviderAdapterV2SessionRuntime;
      const layerTest = ThreadManagementService.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.mock(Orchestrator.OrchestratorV2)({
              getThreadRecords: () =>
                Effect.succeed({
                  thread: {
                    id: threadId,
                    deletedAt: null,
                    activeProviderThreadId: providerThreadId,
                  },
                  providerThreads: [providerThread],
                } as unknown as OrchestrationV2ThreadProjection),
            }),
            Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({
              get: () =>
                Effect.succeed(state === "no-session" ? Option.none() : Option.some(runtime)),
            }),
          ),
        ),
        Layer.provide(ServerSettings.layerTest()),
        Layer.provide(layerReceiptsTest),
      );
      const result = yield* Effect.gen(function* () {
        const service = yield* ThreadManagementService.ThreadManagementService;
        return yield* service
          .awaitBackgroundTasks({
            threadId,
            taskIds: state.startsWith("no-match") ? ["finished"] : ["tests", "finished"],
            awaited: state !== "no-match-clear",
          })
          .pipe(Effect.result);
      }).pipe(Effect.provide(Layer.merge(layerTest, ThreadCommandExecutor.layer)));

      if (state === "live") {
        expect(result).toMatchObject({
          success: { matched: ["tests"], unmatched: ["finished"] },
        });
        expect(calls).toEqual([{ providerThreadId, awaited: true }]);
      } else if (state === "no-match") {
        expect(result).toMatchObject({
          failure: { _tag: "ThreadManagementBackgroundWaitError", reason: "unmatched" },
        });
        expect(calls).toEqual([{ providerThreadId, awaited: true }]);
      } else if (state === "no-match-clear") {
        expect(result).toMatchObject({ success: { matched: [], unmatched: ["finished"] } });
        expect(calls).toEqual([{ providerThreadId, awaited: false }]);
      } else {
        expect(result).toMatchObject({
          failure: {
            _tag: "ThreadManagementBackgroundWaitError",
            reason: state === "no-session" ? "unavailable" : "unsupported",
          },
        });
        expect(calls).toEqual([]);
      }
    }),
);

it.effect.each([
  "live",
  "unsupported-runtime",
  "refused",
  "queued",
  "delegated_work",
  "delegated-work-partial",
] as const)(
  "rewinds the active provider thread's context and queues its continuation with state %s",
  (state) =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("thread:context-rewind");
      const providerThreadId = ProviderThreadId.make("provider-thread:context-rewind");
      const providerSessionId = ProviderSessionId.make("provider-session:context-rewind");
      const driver = ProviderDriverKind.make("claudeAgent");
      const now = yield* DateTime.now;
      const providerThread: OrchestrationV2ProviderThread = {
        id: providerThreadId,
        driver,
        providerInstanceId: ProviderInstanceId.make("claudeAgent"),
        providerSessionId,
        appThreadId: threadId,
        ownerNodeId: null,
        nativeThreadRef: { driver, nativeId: "native-thread", strength: "strong" },
        nativeConversationHeadRef: null,
        status: "active",
        firstRunOrdinal: 1,
        lastRunOrdinal: 1,
        handoffIds: [],
        forkedFrom: null,
        contextUsage: null,
        nativeMetadata: null,
        createdAt: now,
        updatedAt: now,
      };
      const dispatched: Array<OrchestrationV2Command> = [];
      const continuationMessageId = MessageId.make("message:context-rewind:turn-1");
      const runtime = {
        driver,
        providerSessionId,
        ...(state === "unsupported-runtime"
          ? {}
          : {
              rewindContext: (
                input: Parameters<
                  NonNullable<ProviderAdapter.ProviderAdapterV2SessionRuntime["rewindContext"]>
                >[0],
              ) =>
                state === "refused"
                  ? Effect.fail(
                      new ProviderAdapter.ProviderAdapterContextRewindRefusedError({
                        driver,
                        providerThreadId: input.providerThread.id,
                        reason: "too_small",
                      }),
                    )
                  : input
                      .deliver({ removedToolCalls: 3, continuationMessageId })
                      .pipe(Effect.as({ removedToolCalls: 3 })),
            }),
      } as unknown as ProviderAdapter.ProviderAdapterV2SessionRuntime;
      const layerTest = ThreadManagementService.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.mock(Orchestrator.OrchestratorV2)({
              getThreadRecords: () =>
                Effect.succeed({
                  thread: {
                    id: threadId,
                    projectId: ProjectId.make("project:context-rewind"),
                    deletedAt: null,
                    activeProviderThreadId: providerThreadId,
                    modelSelection: { instanceId: providerThread.providerInstanceId, model: "m" },
                  },
                  providerThreads: [providerThread],
                  // A message queued behind the turn would run before the continuation.
                  runs: state === "queued" ? [{ id: "run:queued", status: "queued" }] : [],
                  subagents:
                    state === "delegated_work" || state === "delegated-work-partial"
                      ? [{ id: "task:running", origin: "app_owned", status: "running" }]
                      : [],
                } as unknown as OrchestrationV2ThreadProjection),
              dispatch: (command) =>
                Effect.sync(() => {
                  dispatched.push(command as OrchestrationV2Command);
                  return { sequence: 1, storedEvents: [] } as never;
                }),
            }),
            Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({
              get: () => Effect.succeedSome(runtime),
            }),
          ),
        ),
        Layer.provide(ServerSettings.layerTest()),
        Layer.provide(layerReceiptsTest),
      );
      const result = yield* Effect.gen(function* () {
        const service = yield* ThreadManagementService.ThreadManagementService;
        return yield* service
          .rewindContext({
            threadId,
            summary: "SUP-1047 belongs to Imani Okafor.",
            // Only a whole-turn rewind forgets the delegation itself.
            wholeTurn: state === "delegated_work",
          })
          .pipe(Effect.result);
      }).pipe(Effect.provide(Layer.merge(layerTest, ThreadCommandExecutor.layer)));

      if (state === "live" || state === "delegated-work-partial") {
        expect(result).toMatchObject({ success: { removedToolCalls: 3 } });
        expect(dispatched).toMatchObject([
          {
            type: "message.dispatch",
            threadId,
            senderThreadId: threadId,
            messageId: continuationMessageId,
            origin: { kind: "system", event: "context rewind" },
            dispatchMode: { type: "queue_after_active" },
            createdBy: "agent",
            creationSource: "server",
          },
        ]);
        expect(dispatched[0]?.type === "message.dispatch" && dispatched[0].text).toContain(
          "SUP-1047 belongs to Imani Okafor.",
        );
      } else {
        expect(result).toMatchObject({
          failure: {
            _tag: "ThreadManagementContextRewindError",
            reason:
              state === "refused"
                ? "too_small"
                : state === "unsupported-runtime"
                  ? "unsupported"
                  : state,
          },
        });
        if (result._tag === "Failure" && state === "refused") {
          expect(result.failure.message).toContain("too small to be worth a rewind");
        }
        expect(dispatched).toEqual([]);
      }
    }),
);

it.effect.each([
  { status: "completed" as const, followUp: "none", settles: true },
  { status: "failed" as const, followUp: "none", settles: false },
  { status: "interrupted" as const, followUp: "none", settles: false },
  { status: "completed" as const, followUp: "notification", settles: true },
  { status: "completed" as const, followUp: "replayed-notification", settles: true },
  { status: "completed" as const, followUp: "delegated", settles: true },
  { status: "completed" as const, followUp: "failed-notification", settles: false },
  { status: "completed" as const, followUp: "held-notification", settles: true },
  { status: "completed" as const, followUp: "user", settles: false },
  { status: "completed" as const, followUp: "steered-notification", settles: false },
  // Send now cancels the queued run; its message joins the run that asked to settle.
  { status: "completed" as const, followUp: "promoted-to-steer", settles: true },
])("settleAfterRun handles $status with $followUp follow-up", ({ status, followUp, settles }) =>
  Effect.gen(function* () {
    const projectId = ProjectId.make("project:thread-management:settle-after-run");
    const threadId = ThreadId.make("thread:thread-management:settle-after-run");
    const runId = RunId.make("run:thread-management:settle-after-run");
    const followUpId = RunId.make(`${runId}:follow-up`);
    const subscribed = yield* Deferred.make<void>();
    const events = yield* Queue.unbounded<OrchestrationV2StoredEvent>();
    const replayRejected = yield* Deferred.make<void>();
    let sequence = 0;
    let sequenceReads = 0;
    let rejectedCommandId: CommandId | undefined;
    const runs = [{ id: runId, ordinal: 1, status, userMessageId: MessageId.make("original") }];
    const nextRun = {
      id: followUpId,
      ordinal: 2,
      status: "running" as OrchestrationV2Run["status"],
      userMessageId: MessageId.make("follow-up"),
    };
    const dispatched: Array<string> = [];
    // The notification starts after the completed run was observed, before settlement commits.
    let raced = false;
    const layerTest = ThreadManagementService.layer.pipe(
      Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
      Layer.provide(
        Layer.mock(Orchestrator.OrchestratorV2)({
          getThreadEventSequence: () =>
            Effect.sync(() => {
              if (followUp === "replayed-notification" && sequenceReads++ === 2) sequence = 1;
              return sequence;
            }),
          restartContinuationPending: () => Effect.succeed(false),
          streamStoredEventsFrom: () =>
            Stream.fromEffect(Deferred.succeed(subscribed, undefined)).pipe(
              Stream.drain,
              Stream.concat(Stream.fromQueue(events)),
            ),
          getThreadRecords: (_threadId, _fields, filter) =>
            Effect.sync(
              () =>
                ({
                  thread: { id: threadId, projectId, deletedAt: null },
                  runs: raced ? [...runs, nextRun] : runs,
                  messages: [
                    { id: MessageId.make("original"), runId, role: "user" as const },
                    {
                      id: nextRun.userMessageId,
                      runId: followUp === "promoted-to-steer" ? runId : followUpId,
                      role: "user" as const,
                      ...(followUp.endsWith("notification") ? { notification: {} } : {}),
                      ...(followUp === "delegated" ? { delegatedCompletion: {} } : {}),
                    },
                    { id: MessageId.make("reply"), runId: followUpId, role: "assistant" as const },
                    ...(followUp === "steered-notification"
                      ? [
                          {
                            id: MessageId.make("user-steer"),
                            runId: followUpId,
                            role: "user" as const,
                          },
                        ]
                      : []),
                  ].filter(
                    (message) =>
                      (filter?.messageIds === undefined ||
                        filter.messageIds.includes(message.id)) &&
                      (filter?.messageRunIds === undefined ||
                        filter.messageRunIds.includes(message.runId)) &&
                      (filter?.messageRoles === undefined ||
                        filter.messageRoles.includes(message.role)),
                  ),
                }) as unknown as OrchestrationV2ThreadProjection,
            ),
          dispatch: (command) =>
            Effect.gen(function* () {
              if (followUp !== "none" && !raced) {
                raced = true;
                rejectedCommandId = command.commandId;
                return yield* new Orchestrator.OrchestratorDispatchError({
                  commandId: command.commandId,
                  commandType: command.type,
                  cause: "Thread is still running",
                });
              }
              if (followUp === "replayed-notification" && command.commandId === rejectedCommandId) {
                yield* Deferred.succeed(replayRejected, undefined);
                return yield* new Orchestrator.OrchestratorCommandPreviouslyRejectedError({
                  commandId: command.commandId,
                  commandType: command.type,
                  detail: "Thread is still running",
                });
              }
              dispatched.push(command.type);
              return { sequence: 1, storedEvents: [] } as never;
            }),
        }),
      ),
      Layer.provide(ServerSettings.layerTest()),
      Layer.provide(layerReceiptsTest),
    );
    const service = yield* ThreadManagementService.ThreadManagementService.pipe(
      Effect.provide(layerTest),
    );
    const fiber = yield* service
      .settleAfterRun({ projectId, threadId, runId })
      .pipe(Effect.forkChild);
    if (followUp !== "none") {
      yield* Deferred.await(subscribed);
      expect(dispatched).toEqual([]);
      nextRun.status =
        followUp === "failed-notification"
          ? "failed"
          : followUp === "held-notification"
            ? "queued"
            : followUp === "promoted-to-steer"
              ? "cancelled"
              : "completed";
      yield* Queue.offer(events, {
        sequence: 1,
        event: { type: "run.updated", threadId, payload: nextRun },
      } as unknown as OrchestrationV2StoredEvent);
    }
    if (followUp === "replayed-notification") {
      yield* Deferred.await(replayRejected);
      expect(dispatched).toEqual([]);
      sequence = 2;
      yield* Queue.offer(events, {
        sequence,
        event: { type: "run.updated", threadId, payload: nextRun },
      } as unknown as OrchestrationV2StoredEvent);
    }
    yield* Fiber.join(fiber);
    expect(dispatched).toEqual(settles ? ["thread.settle"] : []);
  }),
);

it.effect.each([
  {
    name: "kills the thread's own agent and ends its turn",
    others: [] as ReadonlyArray<string>,
    killed: true,
    expected: { outcome: "killed", sharedWithThreadIds: [] },
    teardown: ["release"],
  },
  {
    name: "keeps a process another working thread shares and only ends this turn",
    others: ["thread:thread-management:force-stop:other"],
    killed: false,
    expected: {
      outcome: "shared",
      sharedWithThreadIds: ["thread:thread-management:force-stop:other"],
    },
    teardown: ["detach"],
  },
  {
    name: "still settles a finished run's background work in a shared process",
    others: ["thread:thread-management:force-stop:other"],
    killed: false,
    settledRun: true,
    expected: {
      outcome: "shared",
      sharedWithThreadIds: ["thread:thread-management:force-stop:other"],
    },
    teardown: ["detach"],
  },
  {
    name: "detaches when a sibling starts a turn just before the session is released",
    others: [] as ReadonlyArray<string>,
    killed: false,
    siblingBusy: true,
    expected: { outcome: "shared", sharedWithThreadIds: [] },
    teardown: ["release", "detach"],
  },
  {
    name: "reports a teardown that has not finished in time as still releasing",
    others: [] as ReadonlyArray<string>,
    killed: false,
    releaseHangs: true,
    expected: { outcome: "releasing", sharedWithThreadIds: [] },
    teardown: ["release"],
  },
])("Force stop $name", ({ others, killed, expected, teardown, ...row }) =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("thread:thread-management:force-stop");
    const providerSessionId = ProviderSessionId.make("provider-session:force-stop");
    const providerThreadId = ProviderThreadId.make("provider-thread:force-stop");
    const runId = RunId.make("run:thread-management:force-stop");
    const dispatched: Array<OrchestrationV2Command | { readonly type: string }> = [];
    const teardowns: Array<string> = [];
    const tornDown = yield* Deferred.make<void>();
    const layerTest = ThreadManagementService.layer.pipe(
      Layer.provide(
        Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({
          isLive: () => Effect.succeed(true),
          otherWorkingThreads: () => Effect.succeed(others.map((id) => ThreadId.make(id))),
          releaseUnlessBusy: () =>
            Effect.sync(() => teardowns.push("release")).pipe(
              Effect.andThen(
                "releaseHangs" in row ? Effect.never : Effect.succeed(!("siblingBusy" in row)),
              ),
            ),
          detach: () =>
            Effect.sync(() => teardowns.push("detach")).pipe(
              Effect.andThen(Deferred.succeed(tornDown, undefined)),
              Effect.asVoid,
            ),
        }),
      ),
      Layer.provide(
        Layer.mock(Orchestrator.OrchestratorV2)({
          getThreadRecords: () =>
            Effect.succeed({
              thread: { id: threadId, deletedAt: null },
              runs: [
                {
                  id: runId,
                  ordinal: 1,
                  status: "settledRun" in row ? "completed" : "running",
                  activeAttemptId: "attempt",
                },
                // A queued follow-up neither supersedes the request nor becomes the target.
                { id: RunId.make("run:queued-follow-up"), ordinal: 2, status: "queued" },
              ],
              providerThreads: [{ id: providerThreadId, appThreadId: threadId, providerSessionId }],
              providerTurns: [
                {
                  id: "provider-turn:force-stop",
                  providerThreadId,
                  runAttemptId: "attempt",
                  status: "settledRun" in row ? "completed" : "running",
                },
              ],
            } as unknown as OrchestrationV2ThreadProjection),
          dispatch: (command) =>
            Effect.sync(() => {
              dispatched.push(command);
              return { sequence: 1, storedEvents: [] } as never;
            }),
        }),
      ),
      Layer.provide(
        Layer.succeed(AgentScope, {
          ...AgentScope.defaultValue(),
          kill: () => Effect.succeed(killed),
        }),
      ),
      Layer.provide(ServerSettings.layerTest()),
      Layer.provide(layerReceiptsTest),
    );
    yield* Effect.gen(function* () {
      const service = yield* ThreadManagementService.ThreadManagementService;
      const stopping = yield* service.forceStopThread({ threadId, runId }).pipe(Effect.forkChild);
      yield* TestClock.adjust("10 seconds");
      expect(yield* Fiber.join(stopping)).toEqual(expected);
      expect(dispatched).toMatchObject([
        {
          type: "thread.background-work.settle",
          providerThreadId,
          reason: "Force stopped by user",
        },
      ]);
      if (teardown.at(-1) === "detach") yield* Deferred.await(tornDown);
      expect(teardowns).toEqual(teardown);
    }).pipe(Effect.provide(layerTest));
  }),
);

it.effect("Force stop refuses once a newer run has started, before killing anything", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("thread:thread-management:force-stop-superseded");
    let killed = false;
    const layerTest = ThreadManagementService.layer.pipe(
      Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
      Layer.provide(
        Layer.mock(Orchestrator.OrchestratorV2)({
          getThreadRecords: () =>
            Effect.succeed({
              thread: { id: threadId, deletedAt: null },
              runs: [
                { id: RunId.make("run:stopped"), ordinal: 1, status: "running" },
                { id: RunId.make("run:newer"), ordinal: 2, status: "running" },
              ],
              providerThreads: [],
              providerTurns: [],
            } as unknown as OrchestrationV2ThreadProjection),
        }),
      ),
      Layer.provide(
        Layer.succeed(AgentScope, {
          ...AgentScope.defaultValue(),
          kill: () => Effect.sync(() => (killed = true)),
        }),
      ),
      Layer.provide(ServerSettings.layerTest()),
      Layer.provide(layerReceiptsTest),
    );
    const error = yield* Effect.gen(function* () {
      const service = yield* ThreadManagementService.ThreadManagementService;
      return yield* Effect.flip(
        service.forceStopThread({ threadId, runId: RunId.make("run:stopped") }),
      );
    }).pipe(Effect.provide(layerTest));
    expect(error.reason).toBe("superseded");
    expect(killed).toBe(false);
  }),
);

it.effect("a steer between turns queues while delegated work will wake the thread", () =>
  Effect.gen(function* () {
    const projectId = ProjectId.make("project:thread-management:idle-steer");
    const threadId = ThreadId.make("thread:thread-management:idle-steer");
    const instanceId = ProviderInstanceId.make("codex_work");
    const finished = { id: RunId.make("run:idle-steer:1"), status: "completed", ordinal: 1 };
    for (const pendingTask of [true, false]) {
      const dispatched: Array<{ readonly type: string }> = [];
      const messageId = MessageId.make(`message:idle-steer:${pendingTask}`);
      const queued = { id: RunId.make("run:idle-steer:2"), status: "queued", ordinal: 2 };
      const layerTest = ThreadManagementService.layer.pipe(
        Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
        Layer.provide(
          Layer.mock(Orchestrator.OrchestratorV2)({
            getThreadRecords: () =>
              Effect.succeed({
                thread: {
                  id: threadId,
                  projectId,
                  deletedAt: null,
                  archivedAt: null,
                  modelSelection: { instanceId, model: "test" },
                },
                runs: dispatched.length === 0 ? [finished] : [finished, queued],
                providerTurns: [],
                providerThreads: [],
                subagents: pendingTask ? [{ status: "running" }] : [],
                messages: dispatched.length === 0 ? [] : [{ id: messageId, runId: queued.id }],
                turnItems: [],
              } as unknown as OrchestrationV2ThreadProjection),
            delegatedTaskResultPending: () => Effect.succeed(false),
            dispatch: (command) =>
              Effect.sync(() => {
                dispatched.push(command);
                return { sequence: 1, storedEvents: [] } as never;
              }),
          }),
        ),
        Layer.provide(
          ServerSettings.layerTest({
            providerInstances: { [instanceId]: { driver: "codex", enabled: true } },
          }),
        ),
        Layer.provideMerge(layerReceiptsTest),
      );
      const sent = yield* Effect.gen(function* () {
        const threads = yield* ThreadManagementService.ThreadManagementService;
        return yield* threads
          .sendToThread({
            origin: { kind: "user" as const },
            projectId,
            commandId: CommandId.make(`command:idle-steer:${pendingTask}`),
            threadId,
            messageId,
            text: "Also check the retry path",
            attachments: [],
            mode: "steer",
            createdBy: "agent",
            creationSource: "mcp",
          })
          .pipe(Effect.result);
      }).pipe(Effect.provide(layerTest));
      if (pendingTask) {
        expect(sent._tag).toBe("Success");
        if (sent._tag === "Success") expect(sent.success.delivery).toBe("queued");
        expect(dispatched).toMatchObject([{ dispatchMode: { type: "queue_after_active" } }]);
      } else {
        expect(sent._tag).toBe("Failure");
        if (sent._tag === "Failure")
          expect(sent.failure).toBeInstanceOf(
            ThreadManagementService.ThreadManagementNoSteerableRunError,
          );
        expect(dispatched).toEqual([]);
      }
    }
  }),
);

it.effect.each(["subagent.updated", "provider-thread.updated"] as const)(
  "waitForThread does not reload history for %s progress",
  (eventType) =>
    Effect.gen(function* () {
      const projectId = ProjectId.make("project:thread-management:wait-delegated");
      const threadId = ThreadId.make("thread:thread-management:wait-delegated");
      const runId = RunId.make("run:thread-management:wait-delegated");
      const subscribed = yield* Deferred.make<void>();
      const events = yield* Queue.unbounded<OrchestrationV2StoredEvent>();
      const progressConsumed = yield* Deferred.make<void>();
      let reads = 0;
      const at = (seconds: number) => DateTime.makeUnsafe(seconds * 1_000);
      const run = (id: RunId, ordinal: number, status: OrchestrationV2Run["status"], end: number) =>
        ({
          id,
          ordinal,
          status,
          startedAt: at(end - 1),
          completedAt: status === "running" ? null : at(end),
        }) as unknown as OrchestrationV2Run;
      // The run ended, but a task it delegated still runs and will wake the thread.
      const runs = [run(runId, 1, "completed", 1)];
      const subagents = [{ status: "running" }];
      const stored = (sequence: number, event: object) =>
        ({ sequence, event: { threadId, ...event } }) as unknown as OrchestrationV2StoredEvent;
      const layerTest = ThreadManagementService.layer.pipe(
        Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
        Layer.provide(
          Layer.mock(Orchestrator.OrchestratorV2)({
            getThreadEventSequence: () => Effect.succeed(0),
            restartContinuationPending: () => Effect.succeed(false),
            delegatedTaskResultPending: () => Effect.succeed(false),
            streamStoredEventsFrom: (input) =>
              input?.eventType === undefined || input?.eventType === eventType
                ? Stream.fromEffect(Deferred.succeed(subscribed, undefined)).pipe(
                    Stream.drain,
                    Stream.concat(
                      Stream.fromIterable(
                        Array.from({ length: 50 }, (_, index) =>
                          stored(index + 1, {
                            type: eventType,
                            payload: {
                              status: ["pending", "running", "waiting"][index % 3],
                              pendingBackgroundTasks: [{ taskId: "fixture", kind: "command" }],
                            },
                          }),
                        ),
                      ),
                    ),
                    Stream.concat(
                      Stream.fromEffect(Deferred.succeed(progressConsumed, undefined)).pipe(
                        Stream.drain,
                      ),
                    ),
                    Stream.concat(Stream.fromQueue(events)),
                  )
                : Stream.never,
            getThreadRecords: () =>
              Effect.sync(() => {
                reads++;
                return {
                  thread: { id: threadId, projectId, deletedAt: null },
                  runs,
                  messages: [],
                  subagents,
                  providerThreads: [],
                } as unknown as OrchestrationV2ThreadProjection;
              }),
          }),
        ),
        Layer.provide(ServerSettings.layerTest()),
        Layer.provide(layerReceiptsTest),
      );
      const service = yield* ThreadManagementService.ThreadManagementService.pipe(
        Effect.provide(layerTest),
      );
      const fiber = yield* service
        .waitForThread({
          projectId,
          threadId,
          runId,
          timeoutMs: 60 * 60 * 1_000,
          untilDelegatedWorkSettled: true,
        })
        .pipe(Effect.forkChild);
      yield* Deferred.await(progressConsumed);
      yield* TestClock.adjust(Duration.hours(1));
      const result = yield* Fiber.join(fiber);
      expect(result.timedOut).toBe(true);
      expect(reads).toBe(2);
    }),
);

it.effect.each(["non-member", "new task", "rebuild", "continuation settled"] as const)(
  "waitForThread tracks pending membership across %s events",
  (scenario) =>
    Effect.gen(function* () {
      const projectId = ProjectId.make("project:membership");
      const threadId = ThreadId.make("thread:membership");
      const runId = RunId.make("run:membership");
      const at = DateTime.makeUnsafe(0);
      const run = { id: runId, ordinal: 1, status: "completed", startedAt: at, completedAt: at };
      const consumed = yield* Deferred.make<void>();
      let reads = 0;
      let continuationChecks = 0;
      const task = (id: string, status: string) => ({ id, status });
      const event = (sequence: number, id: string, status: string) =>
        ({
          sequence,
          event: { threadId, type: "subagent.updated", payload: task(id, status) },
        }) as unknown as OrchestrationV2StoredEvent;
      const updates =
        scenario === "continuation settled"
          ? []
          : scenario === "non-member"
            ? [event(1, "other", "completed")]
            : scenario === "new task"
              ? [event(1, "new", "running"), event(2, "original", "completed")]
              : [event(1, "original", "completed"), event(2, "new", "completed")];
      const layerTest = ThreadManagementService.layer.pipe(
        Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
        Layer.provide(
          Layer.mock(Orchestrator.OrchestratorV2)({
            getThreadEventSequence: () => Effect.succeed(0),
            restartContinuationPending: () => Effect.succeed(false),
            delegatedTaskResultPending: () =>
              Effect.sync(() => scenario === "continuation settled" && continuationChecks++ === 0),
            awaitRestartContinuation: () => Effect.void,
            streamStoredEventsFrom: (input) =>
              input?.eventType === undefined || input?.eventType === "subagent.updated"
                ? Stream.fromIterable(updates).pipe(
                    Stream.concat(
                      Stream.fromEffect(Deferred.succeed(consumed, undefined)).pipe(Stream.drain),
                    ),
                    Stream.concat(Stream.never),
                  )
                : Stream.never,
            getThreadRecords: () =>
              Effect.sync(() => {
                reads++;
                const subagents =
                  scenario === "continuation settled" || (scenario === "rebuild" && reads === 3)
                    ? []
                    : [
                        task(
                          reads === 1 || scenario === "non-member" ? "original" : "new",
                          "running",
                        ),
                      ];
                return {
                  thread: { id: threadId, projectId, deletedAt: null },
                  runs: [run],
                  messages: [],
                  subagents,
                  providerThreads: [],
                } as unknown as OrchestrationV2ThreadProjection;
              }),
          }),
        ),
        Layer.provide(ServerSettings.layerTest()),
        Layer.provide(layerReceiptsTest),
      );
      const service = yield* ThreadManagementService.ThreadManagementService.pipe(
        Effect.provide(layerTest),
      );
      const fiber = yield* service
        .waitForThread({
          projectId,
          threadId,
          runId,
          timeoutMs: 60_000,
          untilDelegatedWorkSettled: true,
        })
        .pipe(Effect.forkChild);
      yield* Deferred.await(consumed);
      if (scenario === "non-member" || scenario === "new task")
        yield* TestClock.adjust(Duration.minutes(1));
      const result = yield* Fiber.join(fiber);
      expect(result.timedOut).toBe(scenario === "non-member" || scenario === "new task");
      expect(reads).toBe(scenario === "rebuild" ? 3 : 2);
    }),
);

it.effect(
  "admits two transcript exports at a time and frees a slot on failure or interruption",
  () =>
    Effect.gen(function* () {
      const started = yield* Queue.unbounded<string>();
      const gates = new Map(
        ["a", "b", "c", "d", "e", "f"].map((id) => [
          id,
          Deferred.makeUnsafe<void, Orchestrator.OrchestratorV2Error>(),
        ]),
      );
      const layerTest = ThreadManagementService.layer.pipe(
        Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
        Layer.provide(
          Layer.mock(Orchestrator.OrchestratorV2)({
            getTranscriptByteFloor: () => Effect.succeed(0),
            getThreadSnapshot: (threadId) =>
              Queue.offer(started, threadId).pipe(
                Effect.andThen(Deferred.await(gates.get(threadId)!)),
                Effect.as({
                  schemaVersion: 1,
                  snapshotSequence: 1,
                  projection: {
                    thread: { id: threadId, title: threadId },
                    updatedAt: DateTime.makeUnsafe(0),
                    visibleTurnItems: [],
                  } as unknown as OrchestrationV2ThreadProjection,
                }),
              ),
          }),
        ),
        Layer.provide(ServerSettings.layerTest()),
        Layer.provide(layerReceiptsTest),
      );

      yield* Effect.gen(function* () {
        const threads = yield* ThreadManagementService.ThreadManagementService;
        const exportThread = (id: string) =>
          threads.getThreadTranscript(ThreadId.make(id)).pipe(
            Effect.provideService(ServerEnvironment.ServerEnvironmentIdentity, {
              getEnvironmentId: Effect.succeed(EnvironmentId.make("environment:export")),
            }),
            Effect.forkChild({ startImmediately: true }),
          );
        const a = yield* exportThread("a");
        const b = yield* exportThread("b");
        const c = yield* exportThread("c");
        const d = yield* exportThread("d");
        const e = yield* exportThread("e");
        const f = yield* exportThread("f");
        expect(yield* Queue.takeAll(started)).toEqual(["a", "b"]);

        yield* Fiber.interrupt(c);
        yield* Deferred.fail(
          gates.get("a")!,
          new Orchestrator.OrchestratorProjectionError({ threadId: ThreadId.make("a"), cause: "" }),
        );
        expect(yield* Queue.take(started)).toBe("d");
        yield* Fiber.interrupt(b);
        expect(yield* Queue.take(started)).toBe("e");
        yield* Deferred.succeed(gates.get("d")!, undefined);
        expect(yield* Queue.take(started)).toBe("f");
        yield* Deferred.succeed(gates.get("e")!, undefined);
        yield* Deferred.succeed(gates.get("f")!, undefined);

        expect((yield* Fiber.await(a))._tag).toBe("Failure");
        expect((yield* Fiber.join(d)).threadId).toBe("d");
        expect((yield* Fiber.join(e)).threadId).toBe("e");
        expect((yield* Fiber.join(f)).threadId).toBe("f");
        expect(yield* Queue.size(started)).toBe(0);
      }).pipe(Effect.provide(layerTest));
    }),
);

it.each([
  ["a review answer", { kind: "system", event: "review answer" }, { kind: "user" }],
  [
    "a manual continuation",
    { kind: "system", event: "manual continuation" },
    { kind: "system", event: "manual continuation" },
  ],
] as const)("takes %s from a client as what a client may send", (_name, origin, admitted) => {
  const command = ThreadManagementService.withCreationProvenance(
    {
      type: "message.dispatch",
      origin,
      commandId: CommandId.make("command:claimed-origin"),
      threadId: ThreadId.make("thread:claimed-origin"),
      messageId: MessageId.make("message:claimed-origin"),
      text: "> I approve it.",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "agent",
      creationSource: "server",
    },
    { createdBy: "user", creationSource: "web" },
  );
  expect(command).toMatchObject({ createdBy: "user", origin: admitted });
});
