import { GroupId } from "@weave/contracts";
import {
  CheckpointId,
  CheckpointRef,
  CheckpointScopeId,
  CommandId,
  EnvironmentId,
  MessageId,
  NodeId,
  ORCHESTRATION_V2_WS_METHODS,
  ProjectId,
  ProviderInstanceId,
  ProviderDriverKind,
  RunId,
  ThreadId,
  TurnItemId,
  WS_METHODS,
  type OrchestrationV2Command,
  type OrchestrationV2ContextCarry,
  type OrchestrationV2ThreadLaunchInput,
  XwingEnvironmentId,
  type OrchestrationV2ThreadProjection,
  type ProjectMutation,
} from "@weave/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";
import { RpcClientError } from "effect/rpc";

import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type PreparedConnection,
  type SupervisorConnectionState,
} from "../connection/model.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import * as RpcSession from "../rpc/session.ts";
import { RpcPermissionGuard } from "../rpc/client.ts";
import type { WsRpcProtocolClient } from "../rpc/protocol.ts";
import { v2Now, v2Projection, v2ThreadId } from "../state/orchestrationV2TestFixtures.ts";
import {
  applyThreadRuntimeMode,
  archiveThread,
  interruptThreadTurn,
  revertThreadCheckpoint,
  resumeThreadQueue,
  startThreadTurn,
  prepareThreadTurnCommand,
  setThreadCompactionOverride,
} from "./commands.ts";

const layerTestRandom = Layer.succeed(
  SecureRandom.SecureRandom,
  SecureRandom.make((size) => new Uint8Array(size)),
);

const TARGET = new PrimaryConnectionTarget({
  environmentId: EnvironmentId.make("environment-1"),
  label: "Test environment",
  httpBaseUrl: "https://environment.example.test",
  wsBaseUrl: "wss://environment.example.test",
});

const CONNECTED_STATE: SupervisorConnectionState = {
  ...AVAILABLE_CONNECTION_STATE,
  desired: true,
  phase: "connected",
};

const makeSupervisor = Effect.fn("TestEnvironmentCommands.makeSupervisor")(function* (input: {
  readonly commands: OrchestrationV2Command[];
  readonly projects: ProjectMutation[];
  readonly launches?: OrchestrationV2ThreadLaunchInput[];
  readonly projection?: OrchestrationV2ThreadProjection;
  readonly projectionRequests?: ThreadId[];
  readonly advertiseThreadStop?: boolean;
  readonly advertiseContextCarry?: boolean;
  readonly advertiseContextCarryMoves?: boolean;
  readonly advertiseContextCarrySummary?: boolean;
  readonly advertiseRuntimeModeApply?: boolean;
}) {
  const client = {
    [ORCHESTRATION_V2_WS_METHODS.dispatchCommand]: (command: OrchestrationV2Command) =>
      Effect.sync(() => {
        input.commands.push(command);
        return { sequence: input.commands.length };
      }),
    [WS_METHODS.threadSetCompactionOverride]: () =>
      Effect.fail(
        new RpcClientError.RpcClientError({
          reason: new RpcClientError.RpcClientDefect({
            message: "Unknown RPC thread.setCompactionOverride",
            cause: new Error("Method unavailable"),
          }),
        }),
      ),
    [ORCHESTRATION_V2_WS_METHODS.getThreadProjection]: (requestInput: {
      readonly threadId: ThreadId;
    }) =>
      Effect.sync(() => {
        input.projectionRequests?.push(requestInput.threadId);
        return input.projection ?? v2Projection;
      }),
    [ORCHESTRATION_V2_WS_METHODS.launchThread]: (launchInput: OrchestrationV2ThreadLaunchInput) =>
      Effect.sync(() => {
        input.launches?.push(launchInput);
        return {
          threadId: launchInput.threadId ?? v2ThreadId,
          projection: input.projection ?? v2Projection,
          resumed: false,
        };
      }),
    [WS_METHODS.projectsMutate]: (mutation: ProjectMutation) =>
      Effect.sync(() => {
        input.projects.push(mutation);
        return {
          id: mutation.projectId,
          title: mutation.type === "project.create" ? mutation.title : "Project",
          workspaceRoot:
            mutation.type === "project.create" ? mutation.workspaceRoot : "/workspace/project",
          repositoryIdentity: null,
          faviconPath: null,
          defaultModelSelection: null,
          scripts: [],
          createdAt: "2026-06-06T00:00:00.000Z",
          updatedAt: "2026-06-06T00:00:00.000Z",
          deletedAt: null,
        };
      }),
  } as unknown as WsRpcProtocolClient;
  const session: RpcSession.RpcSession = {
    client,
    initialConfig: Effect.succeed({
      environment: {
        environmentId: TARGET.environmentId,
        capabilities: {
          repositoryIdentity: true,
          sideChatContextRefresh: true,
          ...(input.advertiseThreadStop === true ? { threadStop: true } : {}),
          ...(input.advertiseContextCarry === true ? { contextCarry: true } : {}),
          ...(input.advertiseContextCarryMoves === true ? { contextCarryMoves: true } : {}),
          ...(input.advertiseContextCarrySummary === true ? { contextCarrySummary: true } : {}),
          ...(input.advertiseRuntimeModeApply === false ? {} : { runtimeModeApply: true }),
        },
      },
    } as never),
    subscribeServerConfig: (input = {}) => client.subscribeServerConfig(input),
    ready: Effect.void,
    probe: Effect.void,
    inboundFrames: Effect.succeed(0),
    awaitPendingRequest: Effect.never,
    closed: Effect.never,
  };
  return EnvironmentSupervisor.EnvironmentSupervisor.of({
    target: TARGET,
    state: yield* SubscriptionRef.make(CONNECTED_STATE),
    session: yield* SubscriptionRef.make(Option.some(session)),
    prepared: yield* SubscriptionRef.make(Option.none<PreparedConnection>()),
    connect: Effect.void,
    disconnect: Effect.void,
    retryNow: Effect.void,
  } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"]);
});

describe("V2 environment commands", () => {
  it.effect("distinguishes sending a selected queued message from resuming queue order", () =>
    Effect.gen(function* () {
      const commands: OrchestrationV2Command[] = [];
      const supervisor = yield* makeSupervisor({ commands, projects: [] });
      const threadId = ThreadId.make("thread-1");
      yield* resumeThreadQueue({
        commandId: CommandId.make("send-selected"),
        threadId,
        runId: RunId.make("selected"),
      }).pipe(Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor));
      yield* resumeThreadQueue({
        commandId: CommandId.make("resume-queue"),
        threadId,
      }).pipe(Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor));

      expect(commands).toEqual([
        { type: "queued-run.start", commandId: "send-selected", threadId, runId: "selected" },
        { type: "queue.resume", commandId: "resume-queue", threadId },
      ]);
    }).pipe(Effect.provide(layerTestRandom)),
  );

  it.effect(
    "reports an old server's compaction rejection without dispatching thread metadata",
    () =>
      Effect.gen(function* () {
        const commands: OrchestrationV2Command[] = [];
        const supervisor = yield* makeSupervisor({ commands, projects: [] });
        const error = yield* setThreadCompactionOverride({
          commandId: CommandId.make("old-server-compaction"),
          threadId: v2ThreadId,
          compactionOverride: { instanceId: ProviderInstanceId.make("codex"), value: null },
        }).pipe(
          Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
          Effect.provideService(RpcPermissionGuard, { authorize: () => Effect.void }),
          Effect.flip,
        );
        expect(error).toMatchObject({ _tag: "RpcClientError" });
        expect(commands).toEqual([]);
      }).pipe(Effect.provide(layerTestRandom)),
  );

  it.effect("preserves caller command ids for idempotent V2 commands", () =>
    Effect.gen(function* () {
      const commands: OrchestrationV2Command[] = [];
      const supervisor = yield* makeSupervisor({ commands, projects: [] });

      yield* archiveThread({
        commandId: CommandId.make("queued-command"),
        threadId: ThreadId.make("thread-1"),
      }).pipe(Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor));

      expect(commands).toEqual([
        { type: "thread.archive", commandId: "queued-command", threadId: "thread-1" },
      ]);
    }).pipe(Effect.provide(layerTestRandom)),
  );

  it.effect("resolves run ordinal zero to the persisted thread-start checkpoint", () =>
    Effect.gen(function* () {
      const scopeId = CheckpointScopeId.make("checkpoint-scope-root");
      const checkpointId = CheckpointId.make("checkpoint-thread-start");
      const projection: OrchestrationV2ThreadProjection = {
        ...v2Projection,
        checkpoints: [
          {
            id: checkpointId,
            threadId: v2ThreadId,
            scopeId,
            runId: null,
            nodeId: NodeId.make("node-run-1"),
            parentCheckpointId: null,
            ordinalWithinScope: 0,
            appRunOrdinal: null,
            ref: CheckpointRef.make("refs/weave/thread-start"),
            status: "ready",
            files: [],
            capturedAt: v2Now,
          },
        ],
      };
      const commands: OrchestrationV2Command[] = [];
      const supervisor = yield* makeSupervisor({ commands, projects: [], projection });

      yield* revertThreadCheckpoint({
        commandId: CommandId.make("rollback-thread-start"),
        threadId: v2ThreadId,
        turnCount: 0,
      }).pipe(Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor));

      expect(commands).toEqual([
        {
          type: "checkpoint.rollback",
          commandId: "rollback-thread-start",
          threadId: v2ThreadId,
          scopeId,
          checkpointId,
        },
      ]);
    }).pipe(Effect.provide(layerTestRandom)),
  );

  it.effect("checks an offline message's destination when it executes, before dispatch", () =>
    Effect.gen(function* () {
      const commands: OrchestrationV2Command[] = [];
      const supervisor = yield* makeSupervisor({ commands, projects: [] });
      const input = {
        commandId: CommandId.make("offline-command"),
        threadId: v2ThreadId,
        message: {
          messageId: MessageId.make("offline-message"),
          origin: { kind: "user" as const },
          role: "user" as const,
          text: "Queued while offline",
          attachments: [],
        },
        runtimeMode: "full-access" as const,
        interactionMode: "default" as const,
      };
      const rejected = yield* startThreadTurn({
        ...input,
        expectedEnvironmentId: EnvironmentId.make("another-server"),
      }).pipe(
        Effect.flip,
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
      );
      expect(rejected.message).toContain("different environment");
      expect(commands).toEqual([]);
      yield* startThreadTurn({ ...input, expectedEnvironmentId: TARGET.environmentId }).pipe(
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
      );
      expect(commands).toMatchObject([
        { commandId: "offline-command", messageId: "offline-message" },
      ]);
    }).pipe(Effect.provide(layerTestRandom)),
  );

  it.effect(
    "prepares the same command a send dispatches, so a switch preview binds that send",
    () =>
      Effect.gen(function* () {
        const commands: OrchestrationV2Command[] = [];
        const supervisor = yield* makeSupervisor({
          commands,
          projects: [],
          advertiseContextCarry: true,
          advertiseContextCarryMoves: true,
        });
        const input = {
          commandId: CommandId.make("switch-command"),
          threadId: v2ThreadId,
          message: {
            messageId: MessageId.make("switch-message"),
            origin: { kind: "user" as const },
            role: "user" as const,
            text: "Continue on the other provider",
            attachments: [],
          },
          runtimeMode: "full-access" as const,
          interactionMode: "default" as const,
          contextCarry: { mode: "recent" as const, tokens: 64_000 },
        };
        const provide = Effect.provideService(
          EnvironmentSupervisor.EnvironmentSupervisor,
          supervisor,
        );
        const send = input;
        const prepared = yield* prepareThreadTurnCommand(send).pipe(provide);
        expect(commands).toEqual([]);
        yield* startThreadTurn(send).pipe(provide);
        expect(commands).toEqual([prepared]);
        expect(prepared).toMatchObject({
          contextCarry: { mode: "recent", tokens: 64_000 },
          dispatchMode: { type: "start_immediately" },
        });
        const bootstrapped = yield* prepareThreadTurnCommand({
          ...send,
          bootstrap: { runSetupScript: true },
        }).pipe(provide, Effect.flip);
        expect(bootstrapped.message).toContain("existing thread");
      }).pipe(Effect.provide(layerTestRandom)),
  );

  it.effect(
    "sends a context carry, the whole conversation by default, when the server honors it",
    () =>
      Effect.gen(function* () {
        const sendFull = Effect.fn(function* (
          advertiseContextCarry: boolean,
          contextCarry: OrchestrationV2ContextCarry | undefined,
          dispatchMode?: "start",
          advertiseContextCarrySummary = false,
          advertiseContextCarryMoves = false,
        ) {
          const commands: OrchestrationV2Command[] = [];
          const supervisor = yield* makeSupervisor({
            commands,
            projects: [],
            advertiseContextCarry,
            advertiseContextCarryMoves,
            advertiseContextCarrySummary,
          });
          yield* startThreadTurn({
            commandId: CommandId.make("carry-command"),
            threadId: v2ThreadId,
            message: {
              messageId: MessageId.make("carry-message"),
              origin: { kind: "user" as const },
              role: "user" as const,
              text: "Continue on the other provider",
              attachments: [],
            },
            runtimeMode: "full-access",
            interactionMode: "default",
            ...(contextCarry === undefined ? {} : { contextCarry }),
            ...(dispatchMode === undefined ? {} : { dispatchMode }),
          }).pipe(Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor));
          const [command] = commands;
          return command?.type === "message.dispatch"
            ? {
                contextCarry: command.contextCarry,
                contextCarryExplicit: command.contextCarryExplicit,
              }
            : "not dispatched";
        });
        const send = Effect.fn(function* (
          advertiseContextCarry: boolean,
          contextCarry: OrchestrationV2ContextCarry | undefined,
          dispatchMode?: "start",
          advertiseContextCarrySummary = false,
        ) {
          const result = yield* sendFull(
            advertiseContextCarry,
            contextCarry,
            dispatchMode,
            advertiseContextCarrySummary,
          );
          return typeof result === "string" ? result : result.contextCarry;
        });
        const recent = { mode: "recent", tokens: 32_000 } as const;
        expect(yield* send(true, recent)).toEqual(recent);
        expect(yield* send(true, { mode: "summary" }, "start", true)).toEqual({ mode: "summary" });
        // A Stage-2 server without contextCarrySummary degrades summary cleanly to whole.
        expect(yield* send(true, { mode: "summary" }, "start", false)).toEqual({ mode: "whole" });
        expect(yield* send(true, { mode: "whole" })).toEqual({ mode: "whole" });
        // A send that shows no chooser carries what the chooser shows by default.
        expect(yield* send(true, undefined)).toEqual({ mode: "whole" });
        expect(yield* send(false, recent)).toBeUndefined();
        expect(yield* send(false, undefined)).toBeUndefined();

        // Only emit contextCarryExplicit when the server advertises contextCarryMoves AND a carry was chosen.
        expect(yield* sendFull(true, { mode: "whole" }, undefined, false, false)).toEqual({
          contextCarry: { mode: "whole" },
          contextCarryExplicit: undefined,
        });
        expect(yield* sendFull(true, { mode: "whole" }, undefined, false, true)).toEqual({
          contextCarry: { mode: "whole" },
          contextCarryExplicit: true,
        });
        expect(yield* sendFull(true, { mode: "summary" }, "start", true, true)).toEqual({
          contextCarry: { mode: "summary" },
          contextCarryExplicit: true,
        });
        expect(yield* sendFull(true, undefined, undefined, true, true)).toEqual({
          contextCarry: { mode: "whole" },
          contextCarryExplicit: undefined,
        });
      }).pipe(Effect.provide(layerTestRandom)),
  );

  it.effect("preserves group source, worktree and branch during first-message launch", () =>
    Effect.gen(function* () {
      const launches: OrchestrationV2ThreadLaunchInput[] = [];
      const supervisor = yield* makeSupervisor({ commands: [], projects: [], launches });

      const groupSource = { groupId: GroupId.make("00000000-0000-4000-8000-000000000001") };
      yield* startThreadTurn({
        commandId: CommandId.make("launch-existing-worktree"),
        threadId: v2ThreadId,
        message: {
          messageId: MessageId.make("message-existing-worktree"),
          origin: { kind: "user" as const },
          role: "user",
          text: "Continue here",
          attachments: [],
        },
        runtimeMode: "full-access",
        interactionMode: "default",
        titleSeed: "Continue here",
        bootstrap: {
          createThread: {
            projectId: ProjectId.make("project-1"),
            groupSource,
            title: "Thread",
            modelSelection: v2Projection.thread.modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: "feature",
            worktreePath: "/workspace/project-worktrees/feature",
            createdAt: "2026-06-20T00:00:00.000Z",
          },
        },
      }).pipe(Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor));

      expect(launches[0]).toMatchObject({
        threadId: v2ThreadId,
        title: "Continue here",
        generateTitle: true,
        groupSource,
        workspaceStrategy: {
          type: "existing_worktree",
          worktreePath: "/workspace/project-worktrees/feature",
          branch: "feature",
        },
      });

      yield* startThreadTurn({
        commandId: CommandId.make("launch-xwing-environment"),
        threadId: v2ThreadId,
        message: {
          messageId: MessageId.make("message-xwing-environment"),
          origin: { kind: "user" as const },
          role: "user",
          text: "Work in my environment",
          attachments: [],
        },
        runtimeMode: "full-access",
        interactionMode: "default",
        bootstrap: {
          createThread: {
            projectId: ProjectId.make("project-1"),
            title: "Thread",
            modelSelection: v2Projection.thread.modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            xwingEnvironmentId: XwingEnvironmentId.make("0123abcd"),
            createdAt: "2026-06-20T00:00:00.000Z",
          },
        },
      }).pipe(Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor));

      expect(launches[1]?.workspaceStrategy).toEqual({
        type: "xwing_environment",
        xwingEnvironmentId: "0123abcd",
      });
    }).pipe(Effect.provide(layerTestRandom)),
  );

  it.effect("uses server-resolved delivery intent without fetching the full projection", () =>
    Effect.gen(function* () {
      const commands: OrchestrationV2Command[] = [];
      const projectionRequests: ThreadId[] = [];
      const supervisor = yield* makeSupervisor({ commands, projects: [], projectionRequests });

      for (const [mode, expectedType] of [
        ["queue", "queue_after_active"],
        ["auto", "start_immediately"],
        ["steer", "start_immediately"],
        ["restart", "start_immediately"],
      ] as const) {
        yield* startThreadTurn({
          commandId: CommandId.make(`command-${mode}`),
          threadId: v2ThreadId,
          message: {
            messageId: MessageId.make(`message-${mode}`),
            origin: { kind: "user" },
            role: "user",
            text: mode,
            attachments: [],
          },
          runtimeMode: "full-access",
          interactionMode: "default",
          dispatchMode: mode,
        }).pipe(Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor));

        expect(commands.at(-1)).toMatchObject({
          type: "message.dispatch",
          dispatchMode: { type: expectedType },
          ...(mode === "queue" ? {} : { deliveryIntent: mode }),
        });
      }
      for (const dispatchMode of ["start", "queue"] as const) {
        for (const event of ["manual continuation", "idle compaction"] as const) {
          yield* startThreadTurn({
            threadId: v2ThreadId,
            message: {
              messageId: MessageId.make(`message-${dispatchMode}-${event}`),
              origin: { kind: "user" },
              role: "user",
              text: "Continue",
              attachments: [],
              ...(event === "idle compaction" ? { idleCompaction: "onReturn" as const } : {}),
            },
            ...(event === "manual continuation"
              ? { manualContinuationOfRunId: RunId.make("run:interrupted") }
              : {}),
            runtimeMode: "full-access",
            interactionMode: "default",
            dispatchMode,
          }).pipe(Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor));
          expect(commands.at(-1)).toMatchObject({ origin: { kind: "system", event } });
        }
      }
      expect(projectionRequests).toEqual([]);
    }).pipe(Effect.provide(layerTestRandom)),
  );

  // A dead socket reaches the caller as a protocol error, or as an interrupt when
  // the supervisor closes the session before the protocol reports the error.
  it.effect.each([
    [
      "protocol error",
      new RpcClientError.RpcClientError({
        reason: new RpcClientError.RpcClientDefect({
          message: "socket closed",
          cause: new Error("socket closed"),
        }),
      }),
    ],
    ["session close", Effect.failCause(Cause.interrupt())],
  ] as const)(
    "retries a message dispatch lost to a %s with the same command id and refresh request",
    ([, loss]) =>
      Effect.gen(function* () {
        const commands: OrchestrationV2Command[] = [];
        const supervisor = yield* makeSupervisor({ commands, projects: [] });
        const healthySession = Option.getOrThrow(yield* SubscriptionRef.get(supervisor.session));
        const firstAttemptLost = yield* Deferred.make<void>();
        const lostClient = {
          ...healthySession.client,
          [ORCHESTRATION_V2_WS_METHODS.dispatchCommand]: (command: OrchestrationV2Command) =>
            Effect.gen(function* () {
              commands.push(command);
              yield* SubscriptionRef.set(supervisor.session, Option.none());
              yield* Deferred.succeed(firstAttemptLost, undefined);
              return yield* loss;
            }),
        } as unknown as WsRpcProtocolClient;
        yield* SubscriptionRef.set(
          supervisor.session,
          Option.some({ ...healthySession, client: lostClient }),
        );

        const sendFiber = yield* startThreadTurn({
          commandId: CommandId.make("command-lost-ack"),
          refreshSideChatContext: true,
          threadId: v2ThreadId,
          message: {
            origin: { kind: "user" },
            messageId: MessageId.make("message-lost-ack"),
            role: "user",
            text: "hello",
            attachments: [],
          },
          runtimeMode: "full-access",
          interactionMode: "default",
        }).pipe(
          Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
          Effect.forkChild,
        );
        yield* Deferred.await(firstAttemptLost);
        yield* SubscriptionRef.set(supervisor.session, Option.some(healthySession));
        const exit = yield* Fiber.await(sendFiber);

        expect(
          commands.map((command) => [
            command.type,
            command.commandId,
            command.type === "message.dispatch" && command.refreshSideChatContext,
          ]),
        ).toEqual([
          ["message.dispatch", "command-lost-ack", true],
          ["message.dispatch", "command-lost-ack", true],
        ]);
        expect(Exit.isSuccess(exit)).toBe(true);
      }).pipe(Effect.provide(layerTestRandom)),
  );

  it.effect("stops resending a message whose dispatch keeps losing the socket", () =>
    Effect.gen(function* () {
      const commands: OrchestrationV2Command[] = [];
      const supervisor = yield* makeSupervisor({ commands, projects: [] });
      const healthySession = Option.getOrThrow(yield* SubscriptionRef.get(supervisor.session));
      const dyingClient: WsRpcProtocolClient = {
        ...healthySession.client,
        [ORCHESTRATION_V2_WS_METHODS.dispatchCommand]: (command: OrchestrationV2Command) =>
          Effect.gen(function* () {
            commands.push(command);
            yield* SubscriptionRef.set(
              supervisor.session,
              Option.some({ ...healthySession, client: dyingClient }),
            );
            return yield* new RpcClientError.RpcClientError({
              reason: new RpcClientError.RpcClientDefect({
                message: "socket closed",
                cause: new Error("socket closed"),
              }),
            });
          }),
      } as unknown as WsRpcProtocolClient;
      yield* SubscriptionRef.set(
        supervisor.session,
        Option.some({ ...healthySession, client: dyingClient }),
      );

      const error = yield* startThreadTurn({
        commandId: CommandId.make("command-socket-killer"),
        threadId: v2ThreadId,
        message: {
          origin: { kind: "user" },
          messageId: MessageId.make("message-socket-killer"),
          role: "user",
          text: "hello",
          attachments: [],
        },
        runtimeMode: "full-access",
        interactionMode: "default",
      }).pipe(
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        Effect.flip,
      );

      expect(commands.map((command) => command.commandId)).toEqual([
        "command-socket-killer",
        "command-socket-killer",
        "command-socket-killer",
      ]);
      expect(error._tag).toBe("RpcClientError");
    }).pipe(Effect.provide(layerTestRandom)),
  );

  it.effect("fails a message dispatch the host never answers on a live socket", () =>
    Effect.gen(function* () {
      const commands: OrchestrationV2Command[] = [];
      const supervisor = yield* makeSupervisor({ commands, projects: [] });
      const healthySession = Option.getOrThrow(yield* SubscriptionRef.get(supervisor.session));
      const silentClient = {
        ...healthySession.client,
        [ORCHESTRATION_V2_WS_METHODS.dispatchCommand]: (command: OrchestrationV2Command) =>
          Effect.sync(() => commands.push(command)).pipe(Effect.andThen(Effect.never)),
      } as unknown as WsRpcProtocolClient;
      yield* SubscriptionRef.set(
        supervisor.session,
        Option.some({ ...healthySession, client: silentClient }),
      );

      const sendFiber = yield* startThreadTurn({
        commandId: CommandId.make("command-unanswered"),
        threadId: v2ThreadId,
        message: {
          messageId: MessageId.make("message-unanswered"),
          origin: { kind: "user" },
          role: "user",
          text: "hello",
          attachments: [],
        },
        runtimeMode: "full-access",
        interactionMode: "default",
      }).pipe(
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        Effect.flip,
        Effect.forkChild,
      );
      yield* TestClock.adjust("1 minute");

      expect(sendFiber.pollUnsafe()).toBeDefined();
      expect((yield* Fiber.join(sendFiber))._tag).toBe("EnvironmentRpcUnavailableError");
      expect(commands.map((command) => command.commandId)).toEqual(["command-unanswered"]);
    }).pipe(Effect.provide(layerTestRandom)),
  );

  it.effect("holds a lost message through reconnect backoff until disconnect", () =>
    Effect.gen(function* () {
      const commands: OrchestrationV2Command[] = [];
      const supervisor = yield* makeSupervisor({ commands, projects: [] });
      const healthySession = Option.getOrThrow(yield* SubscriptionRef.get(supervisor.session));
      const lostClient = {
        ...healthySession.client,
        [ORCHESTRATION_V2_WS_METHODS.dispatchCommand]: (command: OrchestrationV2Command) =>
          Effect.gen(function* () {
            commands.push(command);
            yield* SubscriptionRef.set(supervisor.session, Option.none());
            return yield* new RpcClientError.RpcClientError({
              reason: new RpcClientError.RpcClientDefect({
                message: "socket closed",
                cause: new Error("socket closed"),
              }),
            });
          }),
      } as unknown as WsRpcProtocolClient;
      const send = (resendAfterSocketLoss: boolean) =>
        Effect.gen(function* () {
          yield* SubscriptionRef.set(
            supervisor.session,
            Option.some({ ...healthySession, client: lostClient }),
          );
          return yield* startThreadTurn({
            commandId: CommandId.make(`command-host-gone-${resendAfterSocketLoss}`),
            threadId: v2ThreadId,
            message: {
              origin: { kind: "user" },
              messageId: MessageId.make(`message-host-gone-${resendAfterSocketLoss}`),
              role: "user",
              text: "hello",
              attachments: [],
            },
            runtimeMode: "full-access",
            interactionMode: "default",
            resendAfterSocketLoss,
          }).pipe(
            Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
            Effect.flip,
            Effect.forkChild,
          );
        });

      const optedOut = yield* send(false);
      expect((yield* Fiber.join(optedOut))._tag).toBe("RpcClientError");

      const waiting = yield* send(true);
      yield* SubscriptionRef.set(supervisor.state, {
        ...CONNECTED_STATE,
        phase: "backoff" as const,
      });
      yield* TestClock.adjust("2 minutes");
      expect(waiting.pollUnsafe()).toBeUndefined();
      yield* SubscriptionRef.set(supervisor.state, AVAILABLE_CONNECTION_STATE);
      expect((yield* Fiber.join(waiting))._tag).toBe("RpcClientError");
      expect(commands.map((command) => command.commandId)).toEqual([
        "command-host-gone-false",
        "command-host-gone-true",
      ]);
    }).pipe(Effect.provide(layerTestRandom)),
  );

  it.effect("Stop with no run left ends the thread's pull request watches", () =>
    Effect.gen(function* () {
      const link = {
        host: "github.com",
        repository: "pingdotgg/t3code",
        url: "https://github.com/pingdotgg/t3code/pull/7",
        source: "agent" as const,
        linkedAt: "2026-10-05T00:00:00.000Z",
        snapshot: null,
        stack: null,
      };
      const watch = {
        startedAt: "2026-10-05T00:00:00.000Z",
        headSha: null,
        failedChecks: [],
        passed: false,
        passedChecks: [],
        remarksThrough: "2026-10-05T00:00:00.000Z",
        remarkIds: [],
        conflicting: false,
        wakes: 0,
      };
      const projection: OrchestrationV2ThreadProjection = {
        ...v2Projection,
        thread: {
          ...v2Projection.thread,
          pullRequests: [
            { ...link, number: 7, watch },
            { ...link, number: 8 },
            { ...link, number: 9, source: "stack-dismissed", watch },
          ],
        },
      };
      const commands: OrchestrationV2Command[] = [];
      const supervisor = yield* makeSupervisor({ commands, projects: [], projection });

      yield* interruptThreadTurn({ threadId: v2ThreadId }).pipe(
        Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
      );

      expect(commands).toEqual([
        {
          type: "thread.pull-request.watch",
          commandId: expect.any(String),
          threadId: v2ThreadId,
          host: "github.com",
          repository: "pingdotgg/t3code",
          number: 7,
          watching: false,
        },
      ]);
    }).pipe(Effect.provide(layerTestRandom)),
  );

  it.effect.each(["waiting", "completed", "rolled_back"] as const)(
    "dispatches Stop for %s runs with background commands except rollback",
    (status) =>
      Effect.gen(function* () {
        const waitingRunId = RunId.make("run-waiting");
        const projection: OrchestrationV2ThreadProjection = {
          ...v2Projection,
          runs: [
            {
              id: waitingRunId,
              threadId: v2ThreadId,
              ordinal: 1,
              providerInstanceId: v2Projection.thread.providerInstanceId,
              modelSelection: v2Projection.thread.modelSelection,
              providerThreadId: null,
              userMessageId: MessageId.make("message-waiting"),
              rootNodeId: null,
              activeAttemptId: null,
              status,
              requestedAt: v2Now,
              startedAt: v2Now,
              completedAt: null,
              checkpointId: null,
              contextHandoffId: null,
            },
          ],
          turnItems: [
            {
              id: TurnItemId.make("background-command"),
              threadId: v2ThreadId,
              runId: waitingRunId,
              nodeId: null,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 1,
              status: "running",
              title: null,
              startedAt: v2Now,
              completedAt: null,
              updatedAt: v2Now,
              type: "command_execution",
              input: "vp run dev",
            },
          ],
        };
        const commands: OrchestrationV2Command[] = [];
        const supervisor = yield* makeSupervisor({ commands, projects: [], projection });

        const result = yield* interruptThreadTurn({ threadId: v2ThreadId }).pipe(
          Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        );

        expect(result).toEqual({ sequence: status === "rolled_back" ? 0 : 1 });
        expect(commands).toEqual(
          status === "rolled_back"
            ? []
            : [
                {
                  type: "run.interrupt",
                  commandId: expect.any(String),
                  threadId: v2ThreadId,
                  runId: waitingRunId,
                  holdQueue: true,
                },
              ],
        );
      }).pipe(Effect.provide(layerTestRandom)),
  );

  it.effect(
    "a native subagent stop targets its owning run rather than holding the parent queue",
    () =>
      Effect.gen(function* () {
        const subagentId = NodeId.make("native-subagent");
        const runId = RunId.make("settled-owner-run");
        const commands: OrchestrationV2Command[] = [];
        const supervisor = yield* makeSupervisor({
          commands,
          projects: [],
          projection: {
            ...v2Projection,
            subagents: [
              {
                id: subagentId,
                threadId: v2ThreadId,
                runId,
                parentNodeId: NodeId.make("owner-node"),
                origin: "provider_native",
                createdBy: "agent",
                driver: ProviderDriverKind.make("claudeAgent"),
                providerInstanceId: ProviderInstanceId.make("claudeAgent"),
                providerThreadId: null,
                childThreadId: ThreadId.make("native-child-thread"),
                nativeTaskRef: null,
                prompt: "Work",
                title: null,
                model: null,
                result: null,
                status: "running",
                startedAt: v2Now,
                completedAt: null,
                updatedAt: v2Now,
              },
            ],
          },
        });
        yield* interruptThreadTurn({
          commandId: CommandId.make("native-stop"),
          threadId: v2ThreadId,
          subagentId,
        }).pipe(Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor));
        expect(commands).toEqual([
          {
            type: "subagent.stop",
            commandId: "native-stop",
            threadId: v2ThreadId,
            runId,
            subagentId,
          },
        ]);
      }).pipe(Effect.provide(layerTestRandom)),
  );

  it.effect(
    "an app-owned subagent stop asks the parent to clear an orphan, then stops the child",
    () =>
      Effect.gen(function* () {
        const subagentId = NodeId.make("app-owned-subagent");
        const runId = RunId.make("parent-run");
        const childThreadId = ThreadId.make("app-owned-child-thread");
        const commands: OrchestrationV2Command[] = [];
        const supervisor = yield* makeSupervisor({
          commands,
          projects: [],
          advertiseThreadStop: true,
          projection: {
            ...v2Projection,
            subagents: [
              {
                id: subagentId,
                threadId: v2ThreadId,
                runId,
                parentNodeId: NodeId.make("owner-node"),
                origin: "app_owned",
                createdBy: "agent",
                driver: ProviderDriverKind.make("codex"),
                providerInstanceId: ProviderInstanceId.make("codex"),
                providerThreadId: null,
                childThreadId,
                nativeTaskRef: null,
                prompt: "Work",
                title: null,
                model: null,
                result: null,
                status: "running",
                startedAt: v2Now,
                completedAt: null,
                updatedAt: v2Now,
              },
            ],
          },
        });
        yield* interruptThreadTurn({
          commandId: CommandId.make("lineage-stop"),
          threadId: v2ThreadId,
          subagentId,
          // A parent run must not be interrupted on the child thread.
          runId,
        }).pipe(Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor));
        expect(commands).toEqual([
          {
            type: "subagent.stop",
            commandId: expect.any(String),
            threadId: v2ThreadId,
            runId,
            subagentId,
          },
          { type: "thread.stop", commandId: "lineage-stop", threadId: childThreadId },
        ]);
      }).pipe(Effect.provide(layerTestRandom)),
  );

  it.effect("stops a thread without relying on background work in the history window", () =>
    Effect.gen(function* () {
      const commands: OrchestrationV2Command[] = [];
      const projectionRequests: ThreadId[] = [];
      const supervisor = yield* makeSupervisor({
        commands,
        projects: [],
        projectionRequests,
        advertiseThreadStop: true,
      });

      const result = yield* interruptThreadTurn({
        commandId: CommandId.make("stop-outside-history-window"),
        threadId: v2ThreadId,
      }).pipe(Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor));

      expect(result).toEqual({ sequence: 1 });
      expect(projectionRequests).toEqual([]);
      expect(commands).toEqual([
        {
          type: "thread.stop",
          commandId: "stop-outside-history-window",
          threadId: v2ThreadId,
        },
      ]);
    }).pipe(Effect.provide(layerTestRandom)),
  );

  it.effect(
    "refuses applyThreadRuntimeMode and startThreadTurn with runtimeModeChange when the host lacks runtimeModeApply",
    () =>
      Effect.gen(function* () {
        const commands: OrchestrationV2Command[] = [];
        const olderHost = yield* makeSupervisor({
          commands,
          projects: [],
          advertiseRuntimeModeApply: false,
        });

        const applyError = yield* applyThreadRuntimeMode({
          commandId: CommandId.make("apply-old-host"),
          threadId: v2ThreadId,
          runtimeMode: "approval-required",
          createdAt: "2026-06-06T00:00:00.000Z",
        }).pipe(
          Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, olderHost),
          Effect.flip,
        );
        expect(applyError._tag).toBe("ConnectionBlockedError");

        const sendError = yield* startThreadTurn({
          commandId: CommandId.make("send-old-host"),
          threadId: v2ThreadId,
          message: {
            messageId: MessageId.make("message-old-host"),
            origin: { kind: "user" },
            role: "user",
            text: "Run with narrowed mode",
            attachments: [],
          },
          runtimeMode: "approval-required",
          runtimeModeChange: "approval-required",
          interactionMode: "default",
          createdAt: "2026-06-06T00:00:00.000Z",
        }).pipe(
          Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, olderHost),
          Effect.flip,
        );
        expect(sendError._tag).toBe("ConnectionBlockedError");
        expect(commands).toEqual([]);

        const capableHost = yield* makeSupervisor({
          commands,
          projects: [],
          advertiseRuntimeModeApply: true,
        });
        yield* startThreadTurn({
          commandId: CommandId.make("send-capable-host"),
          threadId: v2ThreadId,
          message: {
            messageId: MessageId.make("message-capable-host"),
            origin: { kind: "user" },
            role: "user",
            text: "Run with narrowed mode",
            attachments: [],
          },
          runtimeMode: "approval-required",
          runtimeModeChange: "approval-required",
          expectedRuntimeMode: "full-access",
          interactionMode: "default",
          createdAt: "2026-06-06T00:00:00.000Z",
        }).pipe(Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, capableHost));
        expect(commands).toHaveLength(1);
        expect(commands[0]).toMatchObject({
          type: "message.dispatch",
          runtimeMode: "approval-required",
          expectedRuntimeMode: "full-access",
        });
      }).pipe(Effect.provide(layerTestRandom)),
  );
});
