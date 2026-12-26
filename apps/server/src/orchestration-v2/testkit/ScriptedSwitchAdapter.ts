import { providerMessageTextWithAttachmentPaths } from "@weave/provider-core/server/attachmentPrompt";
import { historyResponseItems } from "@weave/provider-core/server/handoffBudget";
import {
  type ChatAttachment,
  MessageId,
  type ModelSelection,
  NodeId,
  type OrchestrationV2ProviderCapabilities,
  type OrchestrationV2ProviderSession,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ProviderTurnTokenUsage,
  type OrchestrationV2ThreadProjection,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  type RuntimeMode,
  ThreadId,
  type ThreadToolOverrides,
  TurnItemId,
  ProviderDriverKind,
} from "@weave/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import { ClaudeBackgroundWorkBlocksQueryReplacementError } from "../Adapters/ClaudeAdapterV2.ts";
import * as EventSink from "../EventSink.ts";
import * as Orchestrator from "../Orchestrator.ts";
import { makeProviderFailure } from "@weave/provider-core/server/failure";
import * as ProviderAdapter from "@weave/provider-core/server/ProviderAdapter";

/**
 * A scripted provider adapter for provider-switch tests: it answers each run with set text, records
 * what each turn received and can refuse, fail or hold a turn on cue.
 */
export interface CapturedTurn {
  readonly driver: ProviderDriverKind;
  readonly threadId: ThreadId;
  readonly providerThreadId: ProviderThreadId;
  readonly text: string;
  readonly modelSelection: ModelSelection;
  readonly attachments: ReadonlyArray<ChatAttachment>;
  readonly nativeThreadId?: string | null;
  readonly providerTurnOrdinal?: number;
  readonly nativeThreadHasTurns?: boolean;
  readonly toolOverrides?: ThreadToolOverrides;
  /** How many sessions had closed when the turn started. */
  readonly closedSessionsAtStart?: number;
  readonly runtimeMode?: RuntimeMode;
  /** Recorded for looks-only threads. */
  readonly runtimePolicy?: ProviderAdapter.ProviderAdapterV2RuntimePolicy;
}

export function unimplemented(driver: ProviderDriverKind, detail: string) {
  return Effect.fail(new ProviderAdapter.ProviderAdapterProtocolError({ driver, detail }));
}

export function makeTestAdapter(input: {
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly capabilities: OrchestrationV2ProviderCapabilities;
  readonly modelSelection: ModelSelection;
  readonly responseByRunOrdinal: Readonly<Record<number, string>>;
  readonly responseByThreadId?: Readonly<Record<string, Readonly<Record<number, string>>>>;
  readonly capturedTurns: Ref.Ref<ReadonlyArray<CapturedTurn>>;
  readonly capturedSteers?: Ref.Ref<ReadonlyArray<string>>;
  readonly injectedHistory?: Ref.Ref<ReadonlyArray<unknown>>;
  /** Offers detached destinations and records each one prepared. */
  readonly preparedThreads?: Ref.Ref<ReadonlyArray<string>>;
  /** Runs while a detached destination is being prepared. */
  readonly whilePreparing?: Ref.Ref<Effect.Effect<void>>;
  readonly failStartOnce?: Ref.Ref<boolean>;
  readonly releaseRunningStartFailure?: Deferred.Deferred<void>;
  readonly refuseStarts?: Ref.Ref<number>;
  readonly refusalCause?: unknown;
  readonly failInjectionOnce?: Ref.Ref<boolean>;
  readonly declineInjection?: boolean;
  /** Declines injected history while set. */
  readonly declineInjectionWhile?: Ref.Ref<boolean>;
  readonly nativeThreadGeneration?: Ref.Ref<number>;
  readonly failResume?: boolean;
  readonly failResumeOnce?: Ref.Ref<boolean>;
  readonly initialContextUsage?: OrchestrationV2ProviderThread["contextUsage"];
  readonly getModelContextWindow?: (selection: ModelSelection) => number | undefined;
  readonly readModelContextWindow?: ProviderAdapter.ProviderAdapterV2SessionRuntime["readModelContextWindow"];
  readonly maxPromptChars?: number;
  readonly canReuseContextUsage?: ProviderAdapter.ProviderAdapterV2SessionRuntime["canReuseContextUsage"];
  readonly tokenUsageByRunOrdinal?: Readonly<
    Record<number, Omit<OrchestrationV2ProviderTurnTokenUsage, "updatedAt">>
  >;
  readonly failure?: ReturnType<typeof makeProviderFailure>;
  /** Resumes a stopped turn natively, as adapters with `resumeTurn` do. */
  readonly resumesTurns?: boolean;
  readonly failedRunOrdinals?: ReadonlySet<number>;
  /** Acknowledges prompts as Claude does, except these runs', which it never reads. */
  readonly unreadRunOrdinals?: ReadonlySet<number>;
  readonly interruptedRunOrdinals?: ReadonlySet<number>;
  readonly cancelledRunOrdinals?: ReadonlySet<number>;
  readonly holdRunOrdinal?: number;
  readonly pendingBackgroundWork?: Ref.Ref<boolean>;
  readonly subagentOnlyBackgroundWork?: boolean;
  readonly holdFirstTurn?: Deferred.Deferred<void>;
  readonly releaseFirstTurn?: Deferred.Deferred<void>;
  /** A tool call the held turn reports running before it holds. */
  readonly heldRunningToolCall?: {
    readonly id: TurnItemId;
    readonly toolName: string;
  };
  readonly backgroundTasksEndWithProcess?: true;
  readonly backgroundWork?: Ref.Ref<boolean>;
  readonly closedSessions?: Ref.Ref<ReadonlyArray<string>>;
  readonly failSessionOpen?: Ref.Ref<boolean>;
  readonly forkThread?: ProviderAdapter.ProviderAdapterV2SessionRuntime["forkThread"];
  /** The window this adapter knows before any session starts. */
  readonly cachedModelContextWindow?: { readonly tokens: number; readonly provisional: boolean };
}): ProviderAdapter.ProviderAdapterV2["Service"] {
  // An adapter with a prompt limit sends attachment paths in its text, as Codex does.
  const renderedText = (message: ProviderAdapter.ProviderAdapterV2TurnMessage) =>
    input.maxPromptChars === undefined
      ? Effect.succeed(message.text)
      : providerMessageTextWithAttachmentPaths({
          text: message.text,
          attachments: message.attachments,
          resolveAttachmentPath: (attachment) => `/attachments/${attachment.id}`,
        });
  return {
    instanceId: input.instanceId,
    driver: input.driver,
    getCapabilities: () => Effect.succeed(input.capabilities),
    switchPlanning: {
      injectsHistory: input.injectedHistory !== undefined,
      cachedModelContextWindow: () => Effect.succeed(input.cachedModelContextWindow),
      ...(input.canReuseContextUsage === undefined
        ? {}
        : { canReuseContextUsage: input.canReuseContextUsage }),
    },
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
    openSession: (sessionInput) =>
      Effect.gen(function* () {
        if (input.failSessionOpen && (yield* Ref.get(input.failSessionOpen))) {
          return yield* new ProviderAdapter.ProviderAdapterOpenSessionError({
            driver: input.driver,
            providerSessionId: sessionInput.providerSessionId,
            requiresSignIn: true,
          });
        }
        const events = yield* PubSub.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
        if (input.closedSessions !== undefined) {
          const closedSessions = input.closedSessions;
          yield* Effect.addFinalizer(() =>
            Ref.update(closedSessions, (ids) => [...ids, sessionInput.providerSessionId]),
          );
        }
        const now = yield* DateTime.now;
        const providerSession: OrchestrationV2ProviderSession = {
          id: sessionInput.providerSessionId,
          driver: input.driver,
          providerInstanceId: input.instanceId,
          status: "ready",
          cwd: sessionInput.runtimePolicy.cwd ?? process.cwd(),
          model: input.modelSelection.model,
          capabilities: input.capabilities,
          createdAt: now,
          updatedAt: now,
          lastError: null,
        };

        const runtime: ProviderAdapter.ProviderAdapterV2SessionRuntime = {
          instanceId: input.instanceId,
          driver: input.driver,
          providerSessionId: sessionInput.providerSessionId,
          providerSession,
          events: Stream.fromPubSub(events),
          ...(input.backgroundTasksEndWithProcess === undefined
            ? {}
            : { backgroundTasksEndWithProcess: input.backgroundTasksEndWithProcess }),
          ...(input.unreadRunOrdinals === undefined ? {} : { acknowledgesPrompts: true }),
          ...(input.pendingBackgroundWork === undefined
            ? {}
            : {
                hasPendingBackgroundWorkForThread: (_thread, options) =>
                  input.subagentOnlyBackgroundWork && options?.includeSubagents !== true
                    ? Effect.succeed(false)
                    : Ref.get(input.pendingBackgroundWork!),
              }),
          ...(input.getModelContextWindow === undefined
            ? {}
            : { getModelContextWindow: input.getModelContextWindow }),
          ...(input.readModelContextWindow === undefined
            ? {}
            : { readModelContextWindow: input.readModelContextWindow }),
          ...(input.maxPromptChars === undefined
            ? {}
            : {
                promptCharsLeft: (message) =>
                  renderedText(message).pipe(
                    Effect.map((text) => input.maxPromptChars! - text.length),
                  ),
              }),
          ...(input.canReuseContextUsage === undefined
            ? {}
            : { canReuseContextUsage: input.canReuseContextUsage }),
          ...(input.backgroundWork === undefined
            ? {}
            : {
                // Like Claude: native subagents are visible only to the session-wide
                // probe, never to the per-thread roster probe.
                hasPendingBackgroundWork: Ref.get(input.backgroundWork),
                hasPendingBackgroundWorkForThread: () => Effect.succeed(false),
              }),
          ensureThread: (threadInput) =>
            Effect.gen(function* () {
              const createdAt = yield* DateTime.now;
              const generation =
                input.nativeThreadGeneration === undefined
                  ? ""
                  : `:${yield* Ref.getAndUpdate(input.nativeThreadGeneration, (value) => value + 1)}`;
              const nativeThreadId = `${input.driver}:${threadInput.threadId}${generation}`;
              return {
                id: ProviderThreadId.make(`provider-thread:${nativeThreadId}`),
                driver: input.driver,
                providerInstanceId: input.instanceId,
                providerSessionId: sessionInput.providerSessionId,
                appThreadId: threadInput.threadId,
                ownerNodeId: null,
                nativeThreadRef: {
                  driver: input.driver,
                  nativeId: nativeThreadId,
                  strength: "strong",
                },
                nativeConversationHeadRef: null,
                status: "idle",
                firstRunOrdinal: null,
                lastRunOrdinal: null,
                handoffIds: [],
                contextUsage: input.initialContextUsage ?? null,
                forkedFrom: null,
                createdAt,
                updatedAt: createdAt,
              } satisfies OrchestrationV2ProviderThread;
            }),
          ...(input.preparedThreads === undefined
            ? {}
            : {
                prepareDetachedHandoffThread: (threadInput: { readonly threadId: ThreadId }) =>
                  Effect.gen(function* () {
                    const prepared = input.preparedThreads!;
                    if (input.whilePreparing !== undefined) {
                      yield* Effect.flatten(Ref.get(input.whilePreparing));
                    }
                    const count = (yield* Ref.get(prepared)).length;
                    const nativeThreadId = `${input.driver}:${threadInput.threadId}:prepared:${count}`;
                    yield* Ref.update(prepared, (ids) => [...ids, nativeThreadId]);
                    const createdAt = yield* DateTime.now;
                    return {
                      id: ProviderThreadId.make(`provider-thread:${nativeThreadId}`),
                      driver: input.driver,
                      providerInstanceId: input.instanceId,
                      providerSessionId: sessionInput.providerSessionId,
                      appThreadId: threadInput.threadId,
                      ownerNodeId: null,
                      nativeThreadRef: {
                        driver: input.driver,
                        nativeId: nativeThreadId,
                        strength: "strong",
                      },
                      nativeConversationHeadRef: null,
                      status: "idle",
                      firstRunOrdinal: null,
                      lastRunOrdinal: null,
                      handoffIds: [],
                      contextUsage: null,
                      forkedFrom: null,
                      createdAt,
                      updatedAt: createdAt,
                    } satisfies OrchestrationV2ProviderThread;
                  }),
              }),
          resumeThread: ({ providerThread }) =>
            Effect.gen(function* () {
              if (
                input.failResume ||
                (input.failResumeOnce !== undefined &&
                  (yield* Ref.getAndSet(input.failResumeOnce, false)))
              )
                return yield* unimplemented(input.driver, "simulated native resume failure");
              return providerThread;
            }),
          ...(input.injectedHistory === undefined &&
          input.declineInjection !== true &&
          input.declineInjectionWhile === undefined
            ? {}
            : {
                injectHistory: (history: ProviderAdapter.ProviderAdapterV2HistoricalContext) =>
                  (input.injectedHistory === undefined
                    ? Effect.void
                    : Ref.update(input.injectedHistory, (current) => [
                        ...current,
                        ...historyResponseItems(history.messages, history.context),
                      ])
                  ).pipe(
                    Effect.andThen(
                      Effect.gen(function* () {
                        if (input.declineInjection === true) return false;
                        if (
                          input.declineInjectionWhile !== undefined &&
                          (yield* Ref.get(input.declineInjectionWhile))
                        )
                          return false;
                        if (
                          input.failInjectionOnce !== undefined &&
                          (yield* Ref.getAndSet(input.failInjectionOnce, false))
                        )
                          return yield* unimplemented(
                            input.driver,
                            "lost injection acknowledgement",
                          );
                        return true;
                      }),
                    ),
                  ),
              }),
          compactThread: (turnInput) => runtime.startTurn(turnInput),
          startTurn: (turnInput) =>
            Effect.gen(function* () {
              const providerTurnId = ProviderTurnId.make(
                `provider-turn:${input.driver}:${turnInput.threadId}:${turnInput.runOrdinal}`,
              );
              if (
                input.failStartOnce !== undefined &&
                (yield* Ref.getAndSet(input.failStartOnce, false))
              ) {
                if (input.releaseRunningStartFailure !== undefined) {
                  yield* PubSub.publish(events, {
                    type: "provider_turn.updated",
                    driver: input.driver,
                    providerTurn: {
                      id: providerTurnId,
                      providerThreadId: turnInput.providerThread.id,
                      nodeId: turnInput.rootNodeId,
                      runAttemptId: turnInput.attemptId,
                      nativeTurnRef: null,
                      ordinal: turnInput.runOrdinal,
                      status: "running",
                      startedAt: yield* DateTime.now,
                      completedAt: null,
                    },
                  });
                  yield* Deferred.await(input.releaseRunningStartFailure);
                }
                return yield* unimplemented(input.driver, "turn start failed after injection");
              }
              if (
                input.refuseStarts !== undefined &&
                (yield* Ref.getAndUpdate(input.refuseStarts, (left) => Math.max(0, left - 1))) > 0
              )
                return yield* new ProviderAdapter.ProviderAdapterTurnStartError({
                  driver: input.driver,
                  threadId: turnInput.threadId,
                  providerThreadId: turnInput.providerThread.id,
                  runId: turnInput.runId,
                  cause:
                    input.refusalCause ?? new ClaudeBackgroundWorkBlocksQueryReplacementError(),
                });
              yield* Effect.yieldNow;
              const closedSessionsAtStart =
                input.closedSessions === undefined
                  ? undefined
                  : (yield* Ref.get(input.closedSessions)).length;
              const sentText = yield* renderedText(turnInput.message);
              yield* Ref.update(input.capturedTurns, (turns) => [
                ...turns,
                {
                  driver: input.driver,
                  threadId: turnInput.threadId,
                  providerThreadId: turnInput.providerThread.id,
                  text: sentText,
                  modelSelection: turnInput.modelSelection,
                  attachments: turnInput.message.attachments,
                  nativeThreadId: turnInput.providerThread.nativeThreadRef?.nativeId ?? null,
                  providerTurnOrdinal: turnInput.providerTurnOrdinal,
                  ...(turnInput.appThread.toolOverrides === undefined
                    ? {}
                    : { toolOverrides: turnInput.appThread.toolOverrides }),
                  ...(closedSessionsAtStart === undefined ? {} : { closedSessionsAtStart }),
                  runtimeMode: turnInput.runtimePolicy.runtimeMode,
                  ...(turnInput.appThread.looksOnly !== undefined
                    ? { runtimePolicy: turnInput.runtimePolicy }
                    : {}),
                  ...(turnInput.nativeThreadHasTurns === undefined
                    ? {}
                    : { nativeThreadHasTurns: turnInput.nativeThreadHasTurns }),
                },
              ]);
              if (
                input.unreadRunOrdinals?.has(turnInput.runOrdinal) === false &&
                turnInput.onPromptAcknowledged !== undefined
              )
                yield* turnInput.onPromptAcknowledged;
              if (
                turnInput.runOrdinal === (input.holdRunOrdinal ?? 1) &&
                input.holdFirstTurn !== undefined
              ) {
                if (input.heldRunningToolCall !== undefined) {
                  const startedAt = yield* DateTime.now;
                  yield* PubSub.publish(events, {
                    type: "provider_turn.updated",
                    driver: input.driver,
                    providerTurn: {
                      id: providerTurnId,
                      providerThreadId: turnInput.providerThread.id,
                      nodeId: turnInput.rootNodeId,
                      runAttemptId: turnInput.attemptId,
                      nativeTurnRef: null,
                      ordinal: turnInput.runOrdinal,
                      status: "running",
                      startedAt,
                      completedAt: null,
                    },
                  });
                  yield* PubSub.publish(events, {
                    type: "turn_item.updated",
                    driver: input.driver,
                    turnItem: {
                      id: input.heldRunningToolCall.id,
                      threadId: turnInput.threadId,
                      runId: turnInput.runId,
                      nodeId: turnInput.rootNodeId,
                      providerThreadId: turnInput.providerThread.id,
                      providerTurnId,
                      nativeItemRef: null,
                      parentItemId: null,
                      ordinal: turnInput.runOrdinal * 100 + 1,
                      status: "running",
                      title: null,
                      startedAt,
                      completedAt: null,
                      updatedAt: startedAt,
                      type: "dynamic_tool",
                      toolName: input.heldRunningToolCall.toolName,
                      input: {},
                    },
                  });
                }
                yield* Deferred.succeed(input.holdFirstTurn, undefined);
                if (input.releaseFirstTurn === undefined) return;
                yield* Deferred.await(input.releaseFirstTurn);
              }
              const eventTime = yield* DateTime.now;
              const terminalStatus = input.failedRunOrdinals?.has(turnInput.runOrdinal)
                ? "failed"
                : input.interruptedRunOrdinals?.has(turnInput.runOrdinal)
                  ? "interrupted"
                  : input.cancelledRunOrdinals?.has(turnInput.runOrdinal)
                    ? "cancelled"
                    : "completed";
              const scriptedResponse =
                input.responseByThreadId?.[turnInput.threadId]?.[turnInput.runOrdinal];
              const response =
                scriptedResponse ??
                input.responseByRunOrdinal[turnInput.runOrdinal] ??
                `${input.driver} response for run ${turnInput.runOrdinal}`;
              const messageId = MessageId.make(
                `message:${input.driver}:${turnInput.threadId}:${turnInput.runOrdinal}:assistant`,
              );
              const messageNodeId =
                scriptedResponse === undefined
                  ? turnInput.rootNodeId
                  : NodeId.make(`node:${messageId}`);
              const providerEvents: ReadonlyArray<ProviderAdapter.ProviderAdapterV2Event> = [
                {
                  type: "provider_turn.updated",
                  driver: input.driver,
                  providerTurn: {
                    id: providerTurnId,
                    providerThreadId: turnInput.providerThread.id,
                    nodeId: turnInput.rootNodeId,
                    runAttemptId: turnInput.attemptId,
                    nativeTurnRef: {
                      driver: input.driver,
                      nativeId: `native-turn:${turnInput.threadId}:${turnInput.runOrdinal}`,
                      strength: "strong",
                    },
                    ordinal: turnInput.providerTurnOrdinal,
                    status: terminalStatus,
                    startedAt: eventTime,
                    completedAt: eventTime,
                  },
                },
                ...(scriptedResponse === undefined
                  ? []
                  : [
                      {
                        type: "node.updated" as const,
                        driver: input.driver,
                        node: {
                          id: messageNodeId,
                          threadId: turnInput.threadId,
                          runId: turnInput.runId,
                          parentNodeId: turnInput.rootNodeId,
                          rootNodeId: turnInput.rootNodeId,
                          kind: "assistant_message" as const,
                          status: "completed" as const,
                          countsForRun: false,
                          providerThreadId: turnInput.providerThread.id,
                          providerTurnId,
                          nativeItemRef: null,
                          runtimeRequestId: null,
                          checkpointScopeId: null,
                          startedAt: eventTime,
                          completedAt: eventTime,
                        },
                      },
                      {
                        type: "message.updated" as const,
                        driver: input.driver,
                        message: {
                          id: messageId,
                          threadId: turnInput.threadId,
                          runId: turnInput.runId,
                          nodeId: messageNodeId,
                          role: "assistant" as const,
                          text: scriptedResponse,
                          attachments: [],
                          streaming: false,
                          createdBy: "agent" as const,
                          creationSource: "provider" as const,
                          createdAt: eventTime,
                          updatedAt: eventTime,
                        },
                      },
                    ]),
                {
                  type: "turn_item.updated",
                  driver: input.driver,
                  turnItem: {
                    id: TurnItemId.make(
                      `turn-item:${input.driver}:${turnInput.threadId}:${turnInput.runOrdinal}:assistant`,
                    ),
                    threadId: turnInput.threadId,
                    runId: turnInput.runId,
                    nodeId: messageNodeId,
                    providerThreadId: turnInput.providerThread.id,
                    providerTurnId,
                    nativeItemRef: null,
                    parentItemId: null,
                    ordinal: turnInput.runOrdinal * 100 + 1,
                    status: terminalStatus,
                    title: null,
                    startedAt: eventTime,
                    completedAt: eventTime,
                    updatedAt: eventTime,
                    type: "assistant_message",
                    messageId,
                    text: response,
                    streaming: false,
                  },
                },
                {
                  type: "turn.terminal",
                  driver: input.driver,
                  providerThreadId: turnInput.providerThread.id,
                  providerTurnId,
                  runOrdinal: turnInput.runOrdinal,
                  ...(terminalStatus === "failed"
                    ? {
                        status: terminalStatus,
                        failureItemOrdinal: turnInput.runOrdinal * 100 + 2,
                        failure:
                          input.failure ??
                          makeProviderFailure({
                            message: "Simulated provider failure.",
                            code: "simulated_failure",
                            class: "provider_error",
                          }),
                      }
                    : { status: terminalStatus, failure: null }),
                  threadDisposition: "reusable" as const,
                },
              ];
              const reportedUsage = input.tokenUsageByRunOrdinal?.[turnInput.runOrdinal];
              const turnEvent = providerEvents[0];
              if (reportedUsage && turnEvent?.type === "provider_turn.updated") {
                yield* PubSub.publish(events, {
                  ...turnEvent,
                  providerTurn: {
                    ...turnEvent.providerTurn,
                    status: "running",
                    completedAt: null,
                    tokenUsage: { ...reportedUsage, updatedAt: DateTime.formatIso(eventTime) },
                  },
                });
              }
              for (const event of providerEvents) {
                yield* PubSub.publish(events, event);
              }
            }),
          steerTurn: ({ message }) =>
            input.capturedSteers === undefined
              ? Effect.void
              : Ref.update(input.capturedSteers, (steers) => [...steers, message.text]),
          interruptTurn: () => Effect.void,
          ...(input.resumesTurns === true
            ? {
                resumeTurn: (resumeInput: ProviderAdapter.ProviderAdapterV2ResumeTurnInput) =>
                  runtime.startTurn(ProviderAdapter.resumeTurnInput(resumeInput)),
              }
            : {}),
          respondToRuntimeRequest: () => Effect.void,
          readThreadSnapshot: () =>
            unimplemented(input.driver, "readThreadSnapshot unused in provider switch test"),
          rollbackThread: ({ providerThread }) =>
            Effect.succeed({
              providerThread: { ...providerThread, status: "idle" as const },
              providerTurns: [],
              messages: [],
              runtimeRequests: [],
            }),
          forkThread:
            input.forkThread ??
            (() => unimplemented(input.driver, "forkThread unused in provider switch test")),
        };
        return runtime;
      }),
  };
}

export const waitForIdle = Effect.fn("ProviderSwitchTest.waitForIdle")(function* (
  targetThreadId: ThreadId,
) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const eventSink = yield* EventSink.EventSinkV2;
  const isIdle = (projection: OrchestrationV2ThreadProjection) =>
    projection.runs.every(
      (run) =>
        run.checkpointPending !== true &&
        // A held queued run waits for the user, so nothing more happens on its own.
        (run.status === "queued"
          ? run.queueHeld === true
          : !["starting", "running", "waiting"].includes(run.status)),
    );
  const afterSequence = yield* eventSink.latestSequence();
  const current = yield* orchestrator.getThreadProjection(targetThreadId);
  if (isIdle(current)) {
    return current;
  }
  // Projections commit with their events, so each later event is the only time to re-read.
  const [idle] = yield* eventSink.stream({ afterSequence }).pipe(
    Stream.mapEffect(() => orchestrator.getThreadProjection(targetThreadId)),
    Stream.filter(isIdle),
    Stream.take(1),
    Stream.runCollect,
  );
  if (idle === undefined) {
    return yield* Effect.die(
      new Error("Provider switch test event stream ended before the thread went idle"),
    );
  }
  return idle;
});
