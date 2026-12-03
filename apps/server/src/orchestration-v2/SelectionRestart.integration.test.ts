import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  type ModelSelection,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ProviderCapabilities,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ProviderSession,
  type OrchestrationV2ProviderThread,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  type RunId,
  type RuntimeMode,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ThreadMessageIntake from "./ThreadMessageIntake.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";

const driver = ProviderDriverKind.make("codex");
const providerInstanceId = ProviderInstanceId.make("codex-restart-test");
const initialSelection = {
  instanceId: providerInstanceId,
  model: "restart-model-a",
} satisfies ModelSelection;
const replacementSelection = {
  instanceId: providerInstanceId,
  model: "restart-model-b",
} satisfies ModelSelection;
const seedSelection = {
  instanceId: providerInstanceId,
  model: "seed-model",
} satisfies ModelSelection;
const modelSwitches = (projection: OrchestrationV2ThreadProjection) =>
  projection.turnItems.flatMap((item) =>
    item.type === "user_message" && item.modelSwitch !== undefined ? [item.modelSwitch] : [],
  );
const pooledCapabilities: OrchestrationV2ProviderCapabilities = CodexProviderCapabilitiesV2;
const exclusiveCapabilities: OrchestrationV2ProviderCapabilities = {
  ...CodexProviderCapabilitiesV2,
  sessions: {
    ...CodexProviderCapabilitiesV2.sessions,
    supportsMultipleProviderThreadsPerSession: false,
    supportsModelSwitchInSession: false,
  },
};

interface ActiveTurn {
  readonly input: ProviderAdapter.ProviderAdapterV2TurnInput;
  readonly providerTurnId: ProviderTurnId;
}

interface RestartAdapterState {
  readonly activeTurn: ActiveTurn | null;
  readonly opened: ReadonlyArray<{
    readonly model: string | null;
    readonly cwd: string | null;
    readonly runtimeMode: RuntimeMode;
  }>;
  readonly started: ReadonlyArray<{
    readonly model: string;
    readonly cwd: string | null;
    readonly attemptId: string;
    readonly runtimeMode: RuntimeMode;
    readonly text: string;
    readonly providerSessionId: string;
  }>;
  readonly closedSessionCount: number;
  readonly failedReplacementOpen: boolean;
  /** Reported by the session as background work it would lose on release. */
  readonly backgroundWork?: boolean;
  /** Records active steer attempts when testing restart-precedence over deliveryIntent. */
  readonly steered?: ReadonlyArray<string>;
  /** Records providerTurnIds sent to interruptTurn. */
  readonly interruptedTurnIds?: ReadonlyArray<string>;
  /** Holds the first startTurn's provider_turn.updated event asynchronously to test the startup gap. */
  readonly holdFirstTurnEvent?: {
    readonly entered: Deferred.Deferred<void>;
    readonly release: Deferred.Deferred<void>;
  };
  readonly onInterruptTurn?: Deferred.Deferred<ProviderTurnId>;
}

function makeRestartAdapter(
  state: Ref.Ref<RestartAdapterState>,
  sessionCapabilities: OrchestrationV2ProviderCapabilities = pooledCapabilities,
  providerInstanceId = initialSelection.instanceId,
): ProviderAdapter.ProviderAdapterV2["Service"] {
  return {
    instanceId: providerInstanceId,
    driver,
    getCapabilities: () => Effect.succeed(sessionCapabilities),
    planSelectionTransition: ({ current, target }) =>
      Effect.succeed(
        current.model === target.model
          ? ({ type: "apply_on_next_turn" } as const)
          : ({ type: "restart_session" } as const),
      ),
    openSession: (sessionInput) =>
      Effect.gen(function* () {
        const failThisOpen = yield* Ref.modify(state, (current) => {
          const shouldFail =
            sessionInput.modelSelection.model === replacementSelection.model &&
            !current.failedReplacementOpen;
          return [
            shouldFail,
            {
              ...current,
              failedReplacementOpen: current.failedReplacementOpen || shouldFail,
              opened: [
                ...current.opened,
                {
                  model: sessionInput.modelSelection.model,
                  cwd: sessionInput.runtimePolicy.cwd,
                  runtimeMode: sessionInput.runtimePolicy.runtimeMode,
                },
              ],
            },
          ] as const;
        });
        if (failThisOpen) {
          return yield* new ProviderAdapter.ProviderAdapterOpenSessionError({
            driver,
            providerSessionId: sessionInput.providerSessionId,
            cause: "simulated replacement open failure",
          });
        }

        const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
        const now = yield* DateTime.now;
        const providerSession: OrchestrationV2ProviderSession = {
          id: sessionInput.providerSessionId,
          driver,
          providerInstanceId,
          status: "ready",
          cwd: sessionInput.runtimePolicy.cwd ?? "/fallback",
          model: sessionInput.modelSelection.model,
          capabilities: sessionCapabilities,
          createdAt: now,
          updatedAt: now,
          lastError: null,
        };
        yield* Effect.addFinalizer(() =>
          Ref.update(state, (current) => ({
            ...current,
            closedSessionCount: current.closedSessionCount + 1,
          })),
        );

        const publishTerminal = (active: ActiveTurn, status: "completed" | "interrupted") =>
          Effect.gen(function* () {
            const occurredAt = yield* DateTime.now;
            yield* Queue.offer(events, {
              type: "provider_turn.updated",
              driver,
              providerTurn: {
                id: active.providerTurnId,
                providerThreadId: active.input.providerThread.id,
                nodeId: active.input.rootNodeId,
                runAttemptId: active.input.attemptId,
                nativeTurnRef: {
                  driver,
                  nativeId: `native:${active.providerTurnId}`,
                  strength: "strong",
                },
                ordinal: active.input.providerTurnOrdinal,
                status,
                startedAt: occurredAt,
                completedAt: occurredAt,
              },
            });
            yield* Queue.offer(events, {
              type: "turn.terminal",
              driver,
              providerThreadId: active.input.providerThread.id,
              providerTurnId: active.providerTurnId,
              runOrdinal: active.input.runOrdinal,
              status,
              failure: null,
              threadDisposition: "reusable",
            });
          });

        return {
          instanceId: providerInstanceId,
          driver,
          providerSessionId: sessionInput.providerSessionId,
          providerSession,
          events: Stream.fromQueue(events),
          hasPendingBackgroundWork: Ref.get(state).pipe(
            Effect.map((current) => current.backgroundWork === true),
          ),
          ensureThread: (threadInput) =>
            Effect.gen(function* () {
              const createdAt = yield* DateTime.now;
              return {
                id: ProviderThreadId.make(`provider-thread:${threadInput.threadId}`),
                driver,
                providerInstanceId,
                providerSessionId: sessionInput.providerSessionId,
                appThreadId: threadInput.threadId,
                ownerNodeId: null,
                nativeThreadRef: {
                  driver,
                  nativeId: `native-thread:${threadInput.threadId}`,
                  strength: "strong",
                },
                nativeConversationHeadRef: null,
                status: "idle",
                firstRunOrdinal: null,
                lastRunOrdinal: null,
                handoffIds: [],
                forkedFrom: null,
                createdAt,
                updatedAt: createdAt,
              } satisfies OrchestrationV2ProviderThread;
            }),
          resumeThread: ({ providerThread }) => Effect.succeed(providerThread),
          startTurn: (input) =>
            Effect.gen(function* () {
              yield* Ref.update(state, (current) => ({
                ...current,
                started: [
                  ...current.started,
                  {
                    model: input.modelSelection.model,
                    cwd: input.runtimePolicy.cwd,
                    attemptId: input.attemptId,
                    runtimeMode: input.runtimePolicy.runtimeMode,
                    text: input.message.text,
                    providerSessionId: sessionInput.providerSessionId,
                  },
                ],
              }));
              const active = {
                input,
                providerTurnId: ProviderTurnId.make(`provider-turn:${input.attemptId}`),
              } satisfies ActiveTurn;
              if (input.modelSelection.model === initialSelection.model) {
                const hold = (yield* Ref.get(state)).holdFirstTurnEvent;
                const emitRunningTurn = Effect.gen(function* () {
                  const occurredAt = yield* DateTime.now;
                  yield* Ref.update(state, (current) => ({ ...current, activeTurn: active }));
                  yield* Queue.offer(events, {
                    type: "provider_turn.updated",
                    driver,
                    providerTurn: {
                      id: active.providerTurnId,
                      providerThreadId: input.providerThread.id,
                      nodeId: input.rootNodeId,
                      runAttemptId: input.attemptId,
                      nativeTurnRef: {
                        driver,
                        nativeId: `native:${active.providerTurnId}`,
                        strength: "strong",
                      },
                      ordinal: input.providerTurnOrdinal,
                      status: "running",
                      startedAt: occurredAt,
                      completedAt: null,
                    },
                  });
                });
                if (hold !== undefined) {
                  yield* Ref.update(state, (current) => {
                    const { holdFirstTurnEvent: _hold, ...rest } = current;
                    return rest;
                  });
                  yield* Deferred.succeed(hold.entered, undefined);
                  yield* Effect.forkDetach(
                    Deferred.await(hold.release).pipe(Effect.andThen(emitRunningTurn)),
                  );
                  return;
                }
                yield* emitRunningTurn;
                return;
              }
              yield* publishTerminal(active, "completed");
            }),
          steerTurn: (input) =>
            Ref.update(state, (current) => ({
              ...current,
              steered: [...(current.steered ?? []), input.message.text],
            })),
          interruptTurn: (interruptInput) =>
            Effect.gen(function* () {
              yield* Ref.update(state, (current) => ({
                ...current,
                interruptedTurnIds: [
                  ...(current.interruptedTurnIds ?? []),
                  interruptInput.providerTurnId,
                ],
              }));
              const onInterruptTurn = (yield* Ref.get(state)).onInterruptTurn;
              if (onInterruptTurn !== undefined) {
                yield* Deferred.succeed(onInterruptTurn, interruptInput.providerTurnId);
              }
              const active = (yield* Ref.get(state)).activeTurn;
              if (active !== null) {
                const updatedAt = yield* DateTime.now;
                yield* Queue.offer(events, {
                  type: "provider_thread.updated",
                  driver,
                  providerThread: {
                    ...active.input.providerThread,
                    status: "idle",
                    updatedAt,
                  },
                });
                yield* publishTerminal(active, "interrupted");
                yield* Ref.update(state, (current) => ({ ...current, activeTurn: null }));
              }
            }),
          respondToRuntimeRequest: () => Effect.void,
          readThreadSnapshot: () => Effect.die("unused readThreadSnapshot"),
          rollbackThread: () => Effect.die("unused rollbackThread"),
          forkThread: () => Effect.die("unused forkThread"),
        };
      }),
  };
}

it.live("retries a failed selection restart session open before completing", () =>
  Effect.gen(function* () {
    const cwd = yield* checkpointWorkspace("selection-restart-lifecycle");
    const threadId = ThreadId.make("thread:selection-restart-lifecycle");
    const state = yield* Ref.make<RestartAdapterState>({
      activeTurn: null,
      opened: [],
      started: [],
      closedSessionCount: 0,
      failedReplacementOpen: false,
    });
    const layerRegistry = ProviderAdapterRegistry.layerSingle(makeRestartAdapter(state));

    const result = yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const eventSink = yield* EventSink.EventSinkV2;

      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("command:selection-restart:create"),
        threadId,
        projectId: ProjectId.make("project:selection-restart"),
        title: "Selection restart",
        modelSelection: initialSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: cwd,
      });
      const running = yield* eventSink
        .stream({
          threadId,
          afterSequence: yield* eventSink.latestSequence({ threadId }),
        })
        .pipe(
          Stream.map((stored) => stored.event),
          Stream.filter(
            (event) => event.type === "provider-turn.updated" && event.payload.status === "running",
          ),
          Stream.take(1),
          Stream.runDrain,
          Effect.forkScoped,
        );
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        origin: { kind: "user" as const },
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("command:selection-restart:first"),
        threadId,
        messageId: MessageId.make("message:selection-restart:first"),
        text: "first",
        attachments: [],
        modelSelection: initialSelection,
        dispatchMode: { type: "start_immediately" },
      });
      yield* Fiber.join(running);
      yield* worker.drain();
      const activeProjection = yield* orchestrator.getThreadProjection(threadId);
      assert.isTrue(activeProjection.providerTurns.some((turn) => turn.status === "running"));
      const activeRunId = activeProjection.runs[0]?.id;
      if (activeRunId === undefined) {
        return yield* Effect.die("active restart test run is missing");
      }
      yield* eventSink.write({
        events: [
          {
            id: EventId.make("event:selection-restart:inputs"),
            type: "run.updated",
            threadId,
            runId: activeRunId,
            occurredAt: yield* DateTime.now,
            payload: {
              ...activeProjection.runs[0]!,
              inputMessageIds: [activeProjection.runs[0]!.userMessageId],
            },
          },
        ],
      });

      const completed = yield* eventSink
        .stream({
          threadId,
          afterSequence: yield* eventSink.latestSequence({ threadId }),
        })
        .pipe(
          Stream.map((stored) => stored.event),
          Stream.filter(
            (event) => event.type === "run.updated" && event.payload.status === "completed",
          ),
          Stream.take(1),
          Stream.runDrain,
          Effect.forkScoped,
        );
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        origin: { kind: "user" as const },
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("command:selection-restart:second"),
        threadId,
        messageId: MessageId.make("message:selection-restart:second"),
        text: "second",
        attachments: [],
        modelSelection: replacementSelection,
        dispatchMode: { type: "restart_active", targetRunId: activeRunId },
      });
      yield* Fiber.join(completed);
      yield* worker.drain();
      return {
        projection: yield* orchestrator.getThreadProjection(threadId),
        captured: yield* Ref.get(state),
      };
    }).pipe(
      Effect.provide(
        ProviderReplayHarness.layerWithRegistry(
          { name: "selection-restart-lifecycle" },
          layerRegistry,
        ),
      ),
    );
    const { projection, captured } = result;

    assert.lengthOf(projection.runs, 1);
    assert.deepEqual(projection.runs[0]!.inputMessageIds, [
      MessageId.make("message:selection-restart:second"),
    ]);
    assert.lengthOf(projection.attempts, 2);
    assert.deepEqual(
      projection.attempts.map((attempt) => attempt.status),
      ["superseded", "completed"],
    );
    assert.deepEqual(
      projection.providerTurns.map((turn) => turn.status),
      ["interrupted", "completed"],
    );
    assert.isFalse(
      projection.turnItems.some(
        (item) => item.type === "run_interrupt_request" || item.type === "run_interrupt_result",
      ),
      "selection restart supersede must not project hard-Stop interrupt items",
    );
    assert.equal(projection.runs.at(-1)?.modelSelection.model, replacementSelection.model);
    assert.deepEqual(modelSwitches(projection), [
      { from: initialSelection, to: replacementSelection },
    ]);
    assert.equal(projection.runs.at(-1)?.status, "completed");
    assert.isTrue(captured.failedReplacementOpen);
    assert.equal(captured.closedSessionCount, 0);
    assert.deepEqual(
      captured.opened.map((open) => [open.model, open.cwd]),
      [
        [initialSelection.model, cwd],
        [replacementSelection.model, cwd],
        [replacementSelection.model, cwd],
      ],
    );
    assert.deepEqual(
      captured.started.map((turn) => [turn.model, turn.cwd]),
      [
        [initialSelection.model, cwd],
        [replacementSelection.model, cwd],
      ],
    );
    assert.notEqual(
      projection.providerSessions[0]?.id,
      projection.providerThreads[0]?.providerSessionId,
    );
    assert.equal(
      projection.providerThreads[0]?.providerSessionId,
      projection.providerSessions.find((session) => session.model === replacementSelection.model)
        ?.id,
    );
  }),
);

// regression: #22971 an exclusive session closes on detach; that failed the run and held the queue
it.live.each([
  ["pooled", "worktree"],
  ["exclusive", "worktree"],
  ["pooled", "xwing"],
  ["exclusive", "xwing"],
] as const)(
  "a workspace handoff on a %s session to its %s checkout completes its run and starts the queued continuation",
  ([mode, checkout]) =>
    Effect.gen(function* () {
      const cwd = yield* checkpointWorkspace(`workspace-handoff-${mode}-${checkout}`);
      const handoffCwd = yield* checkpointWorkspace(`workspace-handoff-${mode}-${checkout}-target`);
      const threadId = ThreadId.make(`thread:workspace-handoff:${mode}:${checkout}`);
      const developmentEnvironment = {
        xwingEnvironmentId: "aaaaaaaaaaaaaaaa",
        repositorySource: cwd,
        checkoutPath: handoffCwd,
        number: 1,
        name: "Workspace handoff",
      };
      const state = yield* Ref.make<RestartAdapterState>({
        activeTurn: null,
        opened: [],
        started: [],
        closedSessionCount: 0,
        failedReplacementOpen: false,
      });
      const base = makeRestartAdapter(
        state,
        mode === "pooled" ? pooledCapabilities : exclusiveCapabilities,
      );
      // A session that closes on detach is never asked to interrupt: Claude's cannot answer.
      const adapter: ProviderAdapter.ProviderAdapterV2["Service"] =
        mode === "pooled"
          ? base
          : {
              ...base,
              openSession: (input) =>
                base.openSession(input).pipe(
                  Effect.map((session) => ({
                    ...session,
                    interruptTurn: () => Effect.die("an exclusive handoff must not interrupt"),
                  })),
                ),
            };
      const layerRegistry = ProviderAdapterRegistry.layerSingle(adapter);

      const projection = yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const eventSink = yield* EventSink.EventSinkV2;

        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("command:workspace-handoff:create"),
          threadId,
          projectId: ProjectId.make("project:workspace-handoff"),
          title: "Workspace handoff",
          modelSelection: initialSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: cwd,
        });
        const running = yield* eventSink
          .stream({
            threadId,
            afterSequence: yield* eventSink.latestSequence({ threadId }),
          })
          .pipe(
            Stream.map((stored) => stored.event),
            Stream.filter(
              (event) =>
                event.type === "provider-turn.updated" && event.payload.status === "running",
            ),
            Stream.take(1),
            Stream.runDrain,
            Effect.forkScoped,
          );
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          origin: { kind: "user" as const },
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("command:workspace-handoff:first"),
          threadId,
          messageId: MessageId.make("message:workspace-handoff:first"),
          text: "move to a worktree",
          attachments: [],
          modelSelection: initialSelection,
          dispatchMode: { type: "start_immediately" },
        });
        yield* Fiber.join(running);
        yield* worker.drain();

        const selectEnvironment = {
          type: "thread.workspace.select" as const,
          threadId,
          expected: { worktreePath: cwd, xwingEnvironmentId: null },
          worktreePath: handoffCwd,
          branch: "repro-handoff",
          developmentEnvironment,
        };
        if (checkout === "xwing") {
          // Only an agent handing off from its own turn may move a running thread.
          const refused = yield* orchestrator
            .dispatch({
              ...selectEnvironment,
              commandId: CommandId.make("command:workspace-handoff:person-select"),
            })
            .pipe(Effect.flip);
          assert.instanceOf(refused, Orchestrator.OrchestratorWorkspaceSelectionRejectedError);
          assert.equal(refused.reason, "work-in-progress");
        }

        const settled = yield* eventSink
          .stream({
            threadId,
            afterSequence: yield* eventSink.latestSequence({ threadId }),
          })
          .pipe(
            Stream.map((stored) => stored.event),
            Stream.filter(
              (event) =>
                event.type === "run.updated" &&
                event.payload.status !== "running" &&
                event.payload.status !== "queued" &&
                event.payload.status !== "starting",
            ),
            Stream.take(1),
            Stream.runDrain,
            Effect.forkScoped,
          );
        // What t3_worktree_handoff dispatches while the calling turn is still running.
        const handoff = {
          commandId: CommandId.make("command:workspace-handoff:rebind"),
          workspaceChange: "agent-handoff" as const,
          continuation: {
            messageId: MessageId.make("message:workspace-handoff:continuation"),
            text: "continue in the worktree",
          },
        };
        const bound = yield* orchestrator.dispatch(
          checkout === "xwing"
            ? { ...selectEnvironment, ...handoff }
            : {
                type: "thread.metadata.update",
                threadId,
                branch: "repro-handoff",
                worktreePath: handoffCwd,
                ...handoff,
              },
        );
        // The detach can settle the run at once, so its follow-up must exist in the same commit.
        assert.deepEqual(
          bound.storedEvents.flatMap(({ event }) =>
            event.type === "run.created" ? [event.payload.status] : [],
          ),
          ["queued"],
        );
        yield* Fiber.join(settled);
        yield* worker.drain();
        return yield* orchestrator.getThreadProjection(threadId);
      }).pipe(
        Effect.provide(
          ProviderReplayHarness.layerWithRegistry(
            { name: `workspace-handoff-${mode}` },
            layerRegistry,
          ),
        ),
      );

      assert.equal(projection.thread.worktreePath, handoffCwd);
      assert.equal(
        projection.thread.developmentEnvironment?.checkoutPath,
        checkout === "xwing" ? handoffCwd : undefined,
      );
      assert.equal(projection.runs[0]?.status, "completed");
      assert.isNotNull(projection.runs[0]?.checkpointId ?? null);
      assert.isFalse(
        projection.turnItems.some(
          (item) => item.type === "run_interrupt_result" || item.type === "error",
        ),
        "an intentional workspace handoff must not project an interrupt result or a failure",
      );
      assert.deepEqual(
        (yield* Ref.get(state)).started.map((turn) => turn.cwd),
        [cwd, handoffCwd],
      );
    }),
);

it.live("Stop during a restart interrupts the turn the restart could not stop", () =>
  Effect.gen(function* () {
    const cwd = yield* checkpointWorkspace("selection-restart-stop");
    const threadId = ThreadId.make("thread:selection-restart-stop");
    const state = yield* Ref.make<RestartAdapterState>({
      activeTurn: null,
      opened: [],
      started: [],
      closedSessionCount: 0,
      failedReplacementOpen: false,
    });
    const base = makeRestartAdapter(state);
    // A wedged provider ignores the restart's soft cancel; only Stop ends its turn.
    const adapter: ProviderAdapter.ProviderAdapterV2["Service"] = {
      ...base,
      openSession: (input) =>
        base.openSession(input).pipe(
          Effect.map((session) => ({
            ...session,
            interruptTurn: (interrupt: ProviderAdapter.ProviderAdapterV2InterruptInput) =>
              interrupt.requestRuntimeRestart === true
                ? session.interruptTurn(interrupt)
                : Effect.never,
          })),
        ),
    };

    const result = yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const running = yield* orchestrator.streamDomainEvents.pipe(
        Stream.filter(
          (event) => event.type === "provider-turn.updated" && event.payload.status === "running",
        ),
        Stream.take(1),
        Stream.runDrain,
        Effect.forkScoped({ startImmediately: true }),
      );
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("command:selection-restart-stop:create"),
        threadId,
        projectId: ProjectId.make("project:selection-restart-stop"),
        title: "Stop during restart",
        modelSelection: initialSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: cwd,
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        origin: { kind: "user" as const },
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("command:selection-restart-stop:first"),
        threadId,
        messageId: MessageId.make("message:selection-restart-stop:first"),
        text: "first",
        attachments: [],
        modelSelection: initialSelection,
        dispatchMode: { type: "start_immediately" },
      });
      yield* worker.drain();
      yield* Fiber.join(running);
      const runId = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!.id;

      yield* orchestrator.dispatch({
        type: "message.dispatch",
        origin: { kind: "user" as const },
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("command:selection-restart-stop:steer"),
        threadId,
        messageId: MessageId.make("message:selection-restart-stop:steer"),
        text: "Are you still going?",
        attachments: [],
        modelSelection: initialSelection,
        dispatchMode: { type: "restart_active", targetRunId: runId },
      });
      yield* orchestrator.dispatch({
        type: "run.interrupt",
        commandId: CommandId.make("command:selection-restart-stop:stop"),
        threadId,
        runId,
      });
      yield* worker.drain();
      return {
        projection: yield* orchestrator.getThreadProjection(threadId),
        captured: yield* Ref.get(state),
      };
    }).pipe(
      Effect.provide(
        ProviderReplayHarness.layerWithRegistry(
          { name: "selection-restart-stop" },
          ProviderAdapterRegistry.layerSingle(adapter),
        ),
      ),
    );

    assert.isNull(result.captured.activeTurn);
    assert.lengthOf(result.captured.started, 1);
    assert.equal(result.projection.runs[0]?.status, "interrupted");
    assert.deepEqual(
      result.projection.providerTurns.map((turn) => turn.status),
      ["interrupted"],
    );
  }),
);

it.live(
  "restarts the live session on a model change when a newer stopped session record exists",
  () =>
    Effect.gen(function* () {
      const name = "selection-restart-dead-stopped";
      const cwd = yield* checkpointWorkspace(name);
      const threadId = ThreadId.make(`thread:${name}`);
      const state = yield* Ref.make<RestartAdapterState>({
        activeTurn: null,
        opened: [],
        started: [],
        closedSessionCount: 0,
        failedReplacementOpen: true,
      });
      const layerRegistry = ProviderAdapterRegistry.layerSingle(
        makeRestartAdapter(state, exclusiveCapabilities),
      );

      const result = yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const eventSink = yield* EventSink.EventSinkV2;
        const dispatch = (step: string, modelSelection: ModelSelection) =>
          Effect.gen(function* () {
            const terminal = yield* orchestrator.streamDomainEvents.pipe(
              Stream.filter(
                (event) => event.type === "run.updated" && event.payload.status === "completed",
              ),
              Stream.take(1),
              Stream.runDrain,
              Effect.forkScoped,
            );
            yield* orchestrator.dispatch({
              type: "message.dispatch",
              origin: { kind: "user" as const },
              createdBy: "user",
              creationSource: "web",
              commandId: CommandId.make(`${name}:${step}`),
              threadId,
              messageId: MessageId.make(`${name}:${step}`),
              text: step,
              attachments: [],
              modelSelection,
              dispatchMode: { type: "start_immediately" },
            });
            yield* worker.drain();
            yield* Fiber.join(terminal);
            yield* worker.drain();
            return yield* orchestrator.getThreadProjection(threadId);
          });
        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make(`${name}:create`),
          threadId,
          projectId: ProjectId.make(`project:${name}`),
          title: name,
          modelSelection: seedSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: cwd,
        });
        const first = yield* dispatch("first", seedSelection);
        const liveSession = first.providerSessions.find(
          (session) => session.status !== "stopped" && session.status !== "error",
        );
        assert.isDefined(liveSession);

        const deadAt = yield* DateTime.now;
        const deadSession: OrchestrationV2ProviderSession = {
          id: ProviderSessionId.make(`session:${name}:dead`),
          driver,
          providerInstanceId,
          status: "ready",
          cwd,
          model: seedSelection.model,
          capabilities: exclusiveCapabilities,
          createdAt: deadAt,
          updatedAt: deadAt,
          lastError: null,
        };
        yield* eventSink.write({
          events: [
            {
              id: EventId.make(`event:${name}:dead-attached`),
              type: "provider-session.attached",
              threadId,
              driver,
              providerInstanceId,
              occurredAt: deadAt,
              payload: deadSession,
            },
            {
              id: EventId.make(`event:${name}:dead-updated`),
              type: "provider-session.updated",
              threadId,
              driver,
              providerInstanceId,
              occurredAt: deadAt,
              payload: {
                ...deadSession,
                status: "stopped",
                updatedAt: deadAt,
                lastError: null,
              },
            },
          ],
        });

        const switchCommandId = CommandId.make(`${name}:switch`);
        yield* orchestrator.dispatch({
          type: "thread.model-selection.set",
          commandId: switchCommandId,
          threadId,
          modelSelection: replacementSelection,
        });
        yield* worker.drain();
        const storedSwitchEvents = yield* eventSink
          .readByCommandId({ commandId: switchCommandId })
          .pipe(Stream.runCollect);
        const detachedSessionIds = [...storedSwitchEvents].flatMap((stored) =>
          stored.event.type === "provider-session.detached"
            ? [stored.event.payload.providerSessionId]
            : [],
        );

        const second = yield* dispatch("second", replacementSelection);
        return {
          projection: second,
          captured: yield* Ref.get(state),
          liveSessionId: liveSession.id,
          detachedSessionIds,
        };
      }).pipe(Effect.provide(ProviderReplayHarness.layerWithRegistry({ name }, layerRegistry)));

      const { projection, captured } = result;
      assert.lengthOf(projection.runs, 2);
      assert.equal(projection.runs[1]?.modelSelection.model, replacementSelection.model);
      assert.deepEqual(modelSwitches(projection), [
        { from: seedSelection, to: replacementSelection },
      ]);
      assert.deepEqual(result.detachedSessionIds, [result.liveSessionId]);
      assert.equal(captured.closedSessionCount, 1);
      assert.deepEqual(
        captured.opened.map((open) => open.model),
        [seedSelection.model, replacementSelection.model],
      );
      assert.deepEqual(
        captured.started.map((turn) => turn.model),
        [seedSelection.model, replacementSelection.model],
      );
      const servingSession = projection.providerSessions.find(
        (session) =>
          session.id ===
          projection.providerThreads.find(
            (providerThread) => providerThread.id === projection.thread.activeProviderThreadId,
          )?.providerSessionId,
      );
      assert.equal(servingSession?.model, replacementSelection.model);
    }),
);

it.live.each(["active", "idle", "selection-command", "pooled", "separate-home"] as const)(
  "preserves native history only for compatible account switches (%s)",
  (mode) =>
    Effect.gen(function* () {
      const name = `shared-home-${mode}`;
      const cwd = yield* checkpointWorkspace(name);
      const threadId = ThreadId.make(`thread:${name}`);
      const targetId = ProviderInstanceId.make("codex-shadow-account");
      const state = yield* Ref.make<RestartAdapterState>({
        activeTurn: null,
        opened: [],
        started: [],
        closedSessionCount: 0,
        failedReplacementOpen: true,
      });
      const resumes: Array<{
        instanceId: ProviderInstanceId;
        nativeId: string | null | undefined;
      }> = [];
      const messages: string[] = [];
      const capabilities = mode === "pooled" ? pooledCapabilities : exclusiveCapabilities;
      const adapters = [providerInstanceId, targetId].map((instanceId) => {
        const base = makeRestartAdapter(state, capabilities, instanceId);
        return {
          ...base,
          openSession: (input) =>
            base.openSession(input).pipe(
              Effect.map((session) => ({
                ...session,
                resumeThread: (input) =>
                  Effect.gen(function* () {
                    resumes.push({
                      instanceId,
                      nativeId: input.providerThread.nativeThreadRef?.nativeId,
                    });
                    return yield* session.resumeThread(input);
                  }),
                startTurn: (input) =>
                  Effect.gen(function* () {
                    messages.push(input.message.text);
                    yield* session.startTurn(input);
                  }),
              })),
            ),
        } satisfies ProviderAdapter.ProviderAdapterV2["Service"];
      });
      const layerRegistry = Layer.succeed(ProviderAdapterRegistry.ProviderAdapterRegistryV2, {
        get: (instanceId) =>
          Effect.succeed(adapters.find((adapter) => adapter.instanceId === instanceId)!),
        list: () => Effect.succeed([providerInstanceId, targetId]),
        getMetadata: (instanceId) =>
          Effect.succeed({
            driver,
            continuationKey:
              mode === "separate-home" ? `codex:home:/${instanceId}` : "codex:home:/shared",
            enabled: true,
            capabilities,
          }),
      });
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const selection = {
          ...initialSelection,
          model: mode === "active" ? initialSelection.model : "complete",
        };
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make(`${name}:create`),
          threadId,
          projectId: ProjectId.make(`project:${name}`),
          title: name,
          modelSelection: selection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: cwd,
          createdBy: "user",
          creationSource: "web",
        });
        const dispatch = (step: string, modelSelection: ModelSelection, targetRunId?: RunId) =>
          Effect.gen(function* () {
            const terminal = yield* orchestrator.streamDomainEvents.pipe(
              Stream.filter((event) =>
                mode === "active" && step === "first"
                  ? event.type === "provider-turn.updated" && event.payload.status === "running"
                  : event.type === "run.updated" && event.payload.status === "completed",
              ),
              Stream.take(1),
              Stream.runDrain,
              Effect.forkScoped,
            );
            yield* orchestrator.dispatch({
              type: "message.dispatch",
              origin: { kind: "user" as const },
              commandId: CommandId.make(`${name}:${step}`),
              threadId,
              messageId: MessageId.make(`${name}:${step}`),
              text: step,
              attachments: [],
              modelSelection,
              dispatchMode:
                targetRunId === undefined
                  ? { type: "start_immediately" }
                  : { type: "restart_active", targetRunId },
              createdBy: "user",
              creationSource: "web",
            });
            yield* worker.drain();
            yield* Fiber.join(terminal);
            yield* worker.drain();
            return yield* orchestrator.getThreadProjection(threadId);
          });
        const first = yield* dispatch("first", selection);
        const originalThread = first.providerThreads.find(
          (thread) => thread.id === first.thread.activeProviderThreadId,
        )!;
        const targetSelection = { instanceId: targetId, model: "complete" };
        if (mode === "selection-command") {
          yield* orchestrator.dispatch({
            type: "provider.switch",
            commandId: CommandId.make(`${name}:switch`),
            threadId,
            modelSelection: targetSelection,
          });
          yield* worker.drain();
        }
        const second = yield* dispatch(
          "second",
          targetSelection,
          mode === "active" ? first.runs[0]!.id : undefined,
        );
        const targetThread = second.providerThreads.find(
          (thread) => thread.id === second.thread.activeProviderThreadId,
        )!;
        if (mode === "separate-home") {
          assert.notEqual(targetThread.id, originalThread.id);
          assert.lengthOf(second.contextHandoffs, 1);
          assert.lengthOf(second.contextTransfers, 1);
          assert.isEmpty(resumes);
          assert.notEqual(messages[1], "second");
          return;
        }
        assert.equal(targetThread.id, originalThread.id);
        assert.deepEqual(targetThread.nativeThreadRef, originalThread.nativeThreadRef);
        assert.equal(targetThread.providerInstanceId, targetId);
        assert.notEqual(targetThread.providerSessionId, originalThread.providerSessionId);
        assert.isEmpty(second.contextHandoffs);
        assert.isEmpty(second.contextTransfers);
        assert.deepEqual(resumes, [
          { instanceId: targetId, nativeId: originalThread.nativeThreadRef?.nativeId },
        ]);
        assert.deepEqual(messages, ["first", "second"]);
        assert.equal((yield* Ref.get(state)).closedSessionCount, mode === "pooled" ? 0 : 1);
        if (mode === "pooled") {
          assert.isFalse(
            second.providerSessions.some(
              (session) => session.id === originalThread.providerSessionId,
            ),
          );
        }
        const third = yield* dispatch("third", { ...selection, model: "complete" });
        const returnedThread = third.providerThreads.find(
          (thread) => thread.id === third.thread.activeProviderThreadId,
        )!;
        assert.equal(returnedThread.id, originalThread.id);
        assert.deepEqual(returnedThread.nativeThreadRef, originalThread.nativeThreadRef);
        assert.equal(returnedThread.providerInstanceId, providerInstanceId);
        assert.isEmpty(third.contextHandoffs);
        assert.deepEqual(messages, ["first", "second", "third"]);
      }).pipe(Effect.provide(ProviderReplayHarness.layerWithRegistry({ name }, layerRegistry)));
    }),
);

const fixedModeCapabilities: OrchestrationV2ProviderCapabilities = {
  ...exclusiveCapabilities,
  sessions: { ...exclusiveCapabilities.sessions, supportsRuntimeModeSwitchInSession: false },
};

interface SendFields {
  readonly model?: string;
  readonly text?: string;
  readonly runtimeMode?: RuntimeMode;
  readonly expectedRuntimeMode?: RuntimeMode;
  readonly freshContext?: boolean;
  readonly deliveryIntent?: "auto" | "steer" | "restart";
  readonly dispatchMode?: { readonly type: "start_immediately" | "queue_after_active" };
}

/** A full-access thread on the restart adapter: its turns on `initialSelection` keep running. */
const runtimeModeScenario = Effect.fn("SelectionRestartTest.runtimeModeScenario")(function* (
  name: string,
  capabilities: OrchestrationV2ProviderCapabilities,
) {
  const cwd = yield* checkpointWorkspace(`runtime-mode-${name}`);
  const threadId = ThreadId.make(`thread:runtime-mode-${name}`);
  const state = yield* Ref.make<RestartAdapterState>({
    activeTurn: null,
    opened: [],
    started: [],
    closedSessionCount: 0,
    failedReplacementOpen: false,
  });
  const layer = ProviderReplayHarness.layerWithRegistry(
    { name: `runtime-mode-${name}` },
    ProviderAdapterRegistry.layerSingle(makeRestartAdapter(state, capabilities)),
  );
  const create = Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* orchestrator.dispatch({
      type: "thread.create",
      createdBy: "user",
      creationSource: "web",
      commandId: CommandId.make(`command:runtime-mode-${name}:create`),
      threadId,
      projectId: ProjectId.make("project:runtime-mode"),
      title: "Runtime mode change",
      modelSelection: initialSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: cwd,
    });
  });
  const send = (key: string, fields: SendFields = {}) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        origin: { kind: "user" as const },
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make(`command:runtime-mode-${name}:${key}`),
        threadId,
        messageId: MessageId.make(`message:runtime-mode-${name}:${key}`),
        text: fields.text ?? key,
        attachments: [],
        modelSelection: {
          instanceId: providerInstanceId,
          model: fields.model ?? initialSelection.model,
        },
        ...(fields.runtimeMode === undefined ? {} : { runtimeMode: fields.runtimeMode }),
        ...(fields.expectedRuntimeMode === undefined
          ? {}
          : { expectedRuntimeMode: fields.expectedRuntimeMode }),
        ...(fields.freshContext === true ? { freshContext: true } : {}),
        ...(fields.deliveryIntent === undefined ? {} : { deliveryIntent: fields.deliveryIntent }),
        dispatchMode: fields.dispatchMode ?? { type: "start_immediately" },
      });
      yield* worker.drain();
    });
  const applyMode = (runtimeMode: RuntimeMode) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      yield* orchestrator.dispatch({
        type: "thread.runtime-mode.apply",
        commandId: CommandId.make(`command:runtime-mode-${name}:apply:${runtimeMode}`),
        threadId,
        runtimeMode,
      });
      yield* worker.drain();
    });
  /** Runs `action`, then waits for the first later event that matches. */
  const until = <X, Y, Z>(
    matches: (event: OrchestrationV2DomainEvent) => boolean,
    action: Effect.Effect<X, Y, Z>,
  ) =>
    Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const running = yield* eventSink
        .stream({ threadId, afterSequence: yield* eventSink.latestSequence({ threadId }) })
        .pipe(
          Stream.map((stored) => stored.event),
          Stream.filter(matches),
          Stream.take(1),
          Stream.runDrain,
          Effect.forkScoped,
        );
      yield* action;
      yield* Fiber.join(running);
      yield* worker.drain();
    });
  const untilTurnRuns = <X, Y, Z>(action: Effect.Effect<X, Y, Z>) =>
    until(
      (event) => event.type === "provider-turn.updated" && event.payload.status === "running",
      action,
    );
  const projection = Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    return yield* orchestrator.getThreadProjection(threadId);
  });
  return { layer, state, create, send, applyMode, until, untilTurnRuns, projection };
});

it.live("applying an access level to an idle thread saves it without starting a turn", () =>
  Effect.gen(function* () {
    const scenario = yield* runtimeModeScenario("idle", pooledCapabilities);
    const after = yield* Effect.gen(function* () {
      yield* scenario.create;
      yield* scenario.applyMode("approval-required");
      return yield* scenario.projection;
    }).pipe(Effect.provide(scenario.layer));
    assert.equal(after.thread.runtimeMode, "approval-required");
    assert.deepEqual(after.runs, []);
  }),
);

it.live.each([
  { name: "switches in place", capabilities: pooledCapabilities, reopened: false },
  { name: "reopens its session", capabilities: fixedModeCapabilities, reopened: true },
] as const)(
  "applying a narrower access level restarts the running turn under it when the provider $name",
  ({ name, capabilities, reopened }) =>
    Effect.gen(function* () {
      const scenario = yield* runtimeModeScenario(`restart-${reopened}`, capabilities);
      const [after, captured] = yield* Effect.gen(function* () {
        yield* scenario.create;
        yield* scenario.untilTurnRuns(scenario.send("first"));
        yield* scenario.untilTurnRuns(scenario.applyMode("approval-required"));
        return [yield* scenario.projection, yield* Ref.get(scenario.state)] as const;
      }).pipe(Effect.provide(scenario.layer));

      assert.equal(after.thread.runtimeMode, "approval-required", name);
      assert.deepEqual(
        after.providerTurns.map((turn) => turn.status),
        ["interrupted", "running"],
      );
      assert.deepEqual(
        captured.started.map((turn) => turn.runtimeMode),
        ["full-access", "approval-required"],
      );
      assert.include(captured.started[1]?.text, "Supervised");
      // The continuation resumes the same native conversation through the same provider session.
      assert.lengthOf(after.providerThreads, 1);
      assert.equal(captured.started[0]?.providerSessionId, captured.started[1]?.providerSessionId);
      assert.deepEqual(
        captured.opened.map((open) => open.runtimeMode),
        reopened ? ["full-access", "approval-required"] : ["full-access"],
      );
      assert.equal(captured.closedSessionCount, reopened ? 1 : 0);
      assert.equal(after.runs.at(-1)?.runtimeMode, "approval-required");
      assert.isTrue(
        after.messages.some(
          (message) =>
            message.origin?.kind === "system" && message.origin.event === "access level change",
        ),
      );
    }),
);

it.live("a message carrying a changed access level restarts the running turn with it", () =>
  Effect.gen(function* () {
    const scenario = yield* runtimeModeScenario("message", pooledCapabilities);
    const after = yield* Effect.gen(function* () {
      yield* scenario.create;
      yield* scenario.untilTurnRuns(scenario.send("first"));
      yield* scenario.untilTurnRuns(
        scenario.send("narrower", {
          text: "Keep going, but ask first.",
          runtimeMode: "approval-required",
          dispatchMode: { type: "queue_after_active" },
        }),
      );
      return yield* scenario.projection;
    }).pipe(Effect.provide(scenario.layer));
    const captured = yield* Ref.get(scenario.state);

    assert.equal(after.thread.runtimeMode, "approval-required");
    assert.deepEqual(
      captured.started.map((turn) => [turn.runtimeMode, turn.text]),
      [
        ["full-access", "first"],
        ["approval-required", "Keep going, but ask first."],
      ],
    );
  }),
);

it.live("refuses to start a turn on a session opened at another access level", () =>
  Effect.gen(function* () {
    const scenario = yield* runtimeModeScenario("refuse", fixedModeCapabilities);
    const after = yield* Effect.gen(function* () {
      yield* scenario.create;
      yield* scenario.until(
        (event) => event.type === "run.updated" && event.payload.status === "completed",
        scenario.send("first", { model: seedSelection.model }),
      );
      yield* scenario.applyMode("approval-required");
      // Work the release would end appears after the change, so the session cannot reopen.
      yield* Ref.update(scenario.state, (current) => ({ ...current, backgroundWork: true }));
      yield* scenario.until(
        (event) => event.type === "run.updated" && event.payload.status === "failed",
        scenario.send("second", { model: seedSelection.model }),
      );
      return yield* scenario.projection;
    }).pipe(Effect.provide(scenario.layer));
    const captured = yield* Ref.get(scenario.state);

    assert.deepEqual(
      captured.started.map((turn) => turn.runtimeMode),
      ["full-access"],
    );
    assert.equal(after.runs.at(-1)?.status, "failed");
    assert.isTrue(
      after.turnItems.some((item) => JSON.stringify(item).includes("previous access level")),
    );
  }),
);

it.live.each([
  {
    name: "active-steering provider (Codex-like)",
    capabilities: {
      ...pooledCapabilities,
      turns: { ...pooledCapabilities.turns, supportsActiveSteering: true },
    },
  },
  {
    name: "stop-and-queue provider (Claude-like)",
    capabilities: {
      ...fixedModeCapabilities,
      turns: {
        ...fixedModeCapabilities.turns,
        supportsActiveSteering: false,
        supportsSteeringByInterruptRestart: false,
        supportsQueuedMessages: true,
      },
    },
  },
] as const)(
  "a message with deliveryIntent auto and a downgraded access level restarts instead of steering or queuing on a $name",
  ({ name, capabilities }) =>
    Effect.gen(function* () {
      const scenario = yield* runtimeModeScenario(`auto-downgrade-${name}`, capabilities);
      const [after, captured] = yield* Effect.gen(function* () {
        yield* scenario.create;
        yield* scenario.untilTurnRuns(scenario.send("first"));
        yield* scenario.untilTurnRuns(
          scenario.send("downgrade", {
            text: "Now ask before running commands.",
            runtimeMode: "approval-required",
            deliveryIntent: "auto",
          }),
        );
        return [yield* scenario.projection, yield* Ref.get(scenario.state)] as const;
      }).pipe(Effect.provide(scenario.layer));

      assert.equal(after.thread.runtimeMode, "approval-required", name);
      assert.deepEqual(captured.steered ?? [], []);
      assert.deepEqual(
        captured.started.map((turn) => [turn.runtimeMode, turn.text]),
        [
          ["full-access", "first"],
          ["approval-required", "Now ask before running commands."],
        ],
      );
    }),
);

it.live(
  "applying a narrower access level during startup after the running write interrupts the old start and restarts under the new mode",
  () =>
    Effect.gen(function* () {
      const entered = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const interrupted = yield* Deferred.make<ProviderTurnId>();
      const scenario = yield* runtimeModeScenario("startup-gap", pooledCapabilities);
      yield* Ref.update(scenario.state, (current) => ({
        ...current,
        holdFirstTurnEvent: { entered, release },
        onInterruptTurn: interrupted,
      }));
      const [after, captured, interruptedTurnId] = yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        yield* scenario.create;
        // Start turn 1 so startup commits runningWrite and calls startTurn, before provider_turn.updated arrives.
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          origin: { kind: "user" },
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("command:runtime-mode-startup-gap:first"),
          threadId: ThreadId.make("thread:runtime-mode-startup-gap"),
          messageId: MessageId.make("message:runtime-mode-startup-gap:first"),
          text: "first",
          attachments: [],
          modelSelection: initialSelection,
          dispatchMode: { type: "start_immediately" },
        });
        yield* Deferred.await(entered);
        const midProjection = yield* scenario.projection;
        assert.equal(midProjection.runs[0]?.status, "running");
        assert.lengthOf(midProjection.providerTurns, 0);

        // Apply while run 1 is running with no providerTurn recorded yet.
        yield* scenario.untilTurnRuns(scenario.applyMode("approval-required"));

        // Release run 1's delayed provider_turn.updated; RunExecutionService must interrupt it immediately.
        yield* Deferred.succeed(release, undefined);
        const turnId = yield* Deferred.await(interrupted);
        yield* worker.drain();
        return [yield* scenario.projection, yield* Ref.get(scenario.state), turnId] as const;
      }).pipe(Effect.provide(scenario.layer));

      assert.equal(after.thread.runtimeMode, "approval-required");
      assert.equal(after.runs[0]?.status, "interrupted");
      assert.equal(after.runs[1]?.runtimeMode, "approval-required");
      assert.deepEqual(
        captured.started.map((turn) => turn.runtimeMode),
        ["full-access", "approval-required"],
      );
      assert.include(interruptedTurnId, after.runs[0]!.activeAttemptId!);
    }),
);

it.live(
  "a fresh-context send carrying a downgraded access level stops the running turn and starts the replacement under the new mode",
  () =>
    Effect.gen(function* () {
      const scenario = yield* runtimeModeScenario("fresh-downgrade", pooledCapabilities);
      const [after, captured] = yield* Effect.gen(function* () {
        yield* scenario.create;
        yield* scenario.untilTurnRuns(scenario.send("first"));
        yield* scenario.untilTurnRuns(
          scenario.send("fresh-narrower", {
            text: "Start fresh under Supervised.",
            runtimeMode: "approval-required",
            freshContext: true,
            deliveryIntent: "auto",
          }),
        );
        return [yield* scenario.projection, yield* Ref.get(scenario.state)] as const;
      }).pipe(Effect.provide(scenario.layer));

      assert.equal(after.thread.runtimeMode, "approval-required");
      assert.deepEqual(
        after.providerTurns.map((turn) => turn.status),
        ["interrupted", "running"],
      );
      assert.deepEqual(
        captured.started.map((turn) => [turn.runtimeMode, turn.text]),
        [
          ["full-access", "first"],
          ["approval-required", "Start fresh under Supervised."],
        ],
      );
    }),
);

it.live(
  "refuses a message carrying runtimeMode when expectedRuntimeMode no longer matches the thread",
  () =>
    Effect.gen(function* () {
      const scenario = yield* runtimeModeScenario("expected-conflict", pooledCapabilities);
      const [after, failure] = yield* Effect.gen(function* () {
        yield* scenario.create;
        // Another device changed the thread from full-access to auto while mobile uploaded attachments.
        yield* scenario.applyMode("auto");
        const error = yield* Effect.flip(
          scenario.send("stale-mobile", {
            text: "Queued mobile change",
            runtimeMode: "approval-required",
            expectedRuntimeMode: "full-access",
          }),
        );
        return [yield* scenario.projection, error] as const;
      }).pipe(Effect.provide(scenario.layer));

      assert.equal(failure._tag, "OrchestratorCommandRejectedError");
      if (failure._tag === "OrchestratorCommandRejectedError") {
        assert.isTrue(ThreadMessageIntake.dispatchWasNotAccepted(failure));
      }
      assert.equal(after.thread.runtimeMode, "auto");
      assert.deepEqual(after.runs, []);
    }),
);

it.live(
  "narrowing through legacy thread.runtime-mode.set restarts a running turn and prevents steering under the old mode",
  () =>
    Effect.gen(function* () {
      const claudeLikeCapabilities: OrchestrationV2ProviderCapabilities = {
        ...fixedModeCapabilities,
        turns: {
          ...fixedModeCapabilities.turns,
          supportsActiveSteering: true,
          supportsSteeringByInterruptRestart: false,
          supportsQueuedMessages: true,
        },
      };
      const scenario = yield* runtimeModeScenario("legacy-set", claudeLikeCapabilities);
      const [after, captured] = yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        yield* scenario.create;
        yield* scenario.untilTurnRuns(scenario.send("first"));
        yield* scenario.untilTurnRuns(
          Effect.gen(function* () {
            yield* orchestrator.dispatch({
              type: "thread.runtime-mode.set",
              commandId: CommandId.make("command:runtime-mode-legacy-set:narrow"),
              threadId: ThreadId.make("thread:runtime-mode-legacy-set"),
              runtimeMode: "approval-required",
            });
            yield* worker.drain();
          }),
        );
        return [yield* scenario.projection, yield* Ref.get(scenario.state)] as const;
      }).pipe(Effect.provide(scenario.layer));

      assert.equal(after.thread.runtimeMode, "approval-required");
      assert.deepEqual(captured.steered ?? [], []);
      assert.deepEqual(
        captured.started.map((turn) => turn.runtimeMode),
        ["full-access", "approval-required"],
      );
      assert.deepEqual(
        captured.opened.map((open) => open.runtimeMode),
        ["full-access", "approval-required"],
      );
    }),
);

it.live(
  "dispatchMessage turns a steer into a restart when the running turn's recorded runtimeMode differs from the thread's",
  () =>
    Effect.gen(function* () {
      const activeSteeringCaps: OrchestrationV2ProviderCapabilities = {
        ...pooledCapabilities,
        turns: { ...pooledCapabilities.turns, supportsActiveSteering: true },
      };
      const scenario = yield* runtimeModeScenario("steer-mismatch", activeSteeringCaps);
      const [after, captured] = yield* Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        yield* scenario.create;
        yield* scenario.untilTurnRuns(scenario.send("first"));
        // Simulate a thread whose mode already narrowed while run 1's recorded runtimeMode is still full-access.
        const current = yield* scenario.projection;
        const occurredAt = yield* DateTime.now;
        yield* eventSink.write({
          events: [
            {
              id: EventId.make("event:steer-mismatch:narrow"),
              type: "thread.runtime-mode-updated",
              threadId: current.thread.id,
              occurredAt,
              payload: { ...current.thread, runtimeMode: "approval-required" },
            },
          ],
        });
        yield* scenario.untilTurnRuns(
          scenario.send("follow-up", {
            text: "Follow up at narrowed mode",
            deliveryIntent: "steer",
          }),
        );
        return [yield* scenario.projection, yield* Ref.get(scenario.state)] as const;
      }).pipe(Effect.provide(scenario.layer));

      assert.deepEqual(captured.steered ?? [], []);
      assert.deepEqual(
        captured.started.map((turn) => [turn.runtimeMode, turn.text]),
        [
          ["full-access", "first"],
          ["approval-required", "Follow up at narrowed mode"],
        ],
      );
      assert.equal(after.runs.at(-1)?.runtimeMode, "approval-required");
    }),
);

it.live(
  "interrupt-and-restart cancels pending runtime requests from the superseded attempt in the same commit",
  () =>
    Effect.gen(function* () {
      const scenario = yield* runtimeModeScenario("cancel-pending-req", pooledCapabilities);
      const [after, respondFailure] = yield* Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        yield* scenario.create;
        yield* scenario.untilTurnRuns(scenario.send("first"));
        const running = yield* scenario.projection;
        const run = running.runs[0]!;
        const providerTurn = running.providerTurns[0]!;
        const requestId = RuntimeRequestId.make("request:cancel-pending-req:1");
        const now = yield* DateTime.now;
        yield* eventSink.write({
          events: [
            {
              id: EventId.make("event:cancel-pending-req:request"),
              type: "runtime-request.updated",
              threadId: running.thread.id,
              runId: run.id,
              nodeId: run.rootNodeId!,
              providerInstanceId,
              occurredAt: now,
              payload: {
                id: requestId,
                nodeId: run.rootNodeId!,
                providerTurnId: providerTurn.id,
                nativeRequestRef: null,
                kind: "command",
                status: "pending",
                responseCapability: {
                  type: "live",
                  providerSessionId: running.providerSessions[0]!.id,
                },
                createdAt: now,
                resolvedAt: null,
              },
            },
          ],
        });
        yield* scenario.untilTurnRuns(scenario.applyMode("approval-required"));
        const respondError = yield* Effect.flip(
          orchestrator.dispatch({
            type: "runtime-request.respond",
            commandId: CommandId.make("command:cancel-pending-req:respond"),
            threadId: running.thread.id,
            requestId,
            response: { kind: "approval", decision: "accept" },
          }),
        );
        return [yield* scenario.projection, respondError] as const;
      }).pipe(Effect.provide(scenario.layer));

      assert.equal(after.runtimeRequests[0]?.status, "cancelled");
      assert.equal(respondFailure._tag, "OrchestratorDispatchError");
    }),
);
