import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  type ModelSelection,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ProviderCapabilities,
  type OrchestrationV2ProviderSession,
  type OrchestrationV2ProviderThread,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  type RuntimeMode,
  RuntimeRequestId,
  ThreadId,
} from "@weave/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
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
import { checkpointWorkspace } from "@weave/provider-testing/replayWorkspace";
import * as ProviderAdapter from "@weave/provider-core/server/ProviderAdapter";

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
  /** The session takes a new access level, but that work keeps the one it started with. */
  readonly workKeepsAccessLevel?: true;
  readonly workBeyondStop?: true;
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
  readonly holdInterruptTurn?: Deferred.Deferred<void>;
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
          ...((yield* Ref.get(state)).workKeepsAccessLevel === true
            ? {
                workKeepsAccessLevel: true as const,
                hasWorkBeyondStop: () =>
                  Ref.get(state).pipe(Effect.map((current) => current.workBeyondStop === true)),
                hasPendingBackgroundWorkForThread: () =>
                  Ref.get(state).pipe(Effect.map((current) => current.backgroundWork === true)),
              }
            : {}),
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
              const holdInterruptTurn = (yield* Ref.get(state)).holdInterruptTurn;
              if (holdInterruptTurn !== undefined) {
                yield* Deferred.await(holdInterruptTurn);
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
const runtimeModeScenario = Effect.fn("RuntimeModeApplyTest.runtimeModeScenario")(function* (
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
  {
    name: "session keeps its mode",
    capabilities: fixedModeCapabilities,
    work: true,
    refused: true,
  },
  { name: "session can switch", capabilities: pooledCapabilities, work: true, refused: false },
  { name: "nothing runs", capabilities: fixedModeCapabilities, work: false, refused: false },
] as const)(
  "Plan mode changes only where a permission change would, too: $name",
  ({ name, capabilities, work, refused }) =>
    Effect.gen(function* () {
      const scenario = yield* runtimeModeScenario(
        `plan-${name.replaceAll(" ", "-")}`,
        capabilities,
      );
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        yield* scenario.create;
        yield* scenario.until(
          (event) => event.type === "run.updated" && event.payload.status === "completed",
          scenario.send("first", { model: seedSelection.model }),
        );
        const threadId = (yield* scenario.projection).thread.id;
        const setPlan = (interactionMode: "plan" | "default", id: string) =>
          Effect.exit(
            orchestrator.dispatch({
              type: "thread.interaction-mode.set",
              commandId: CommandId.make(`command:${threadId}:${id}`),
              threadId,
              interactionMode,
            }),
          );
        const working = (backgroundWork: boolean) =>
          Ref.update(scenario.state, (current) => ({ ...current, backgroundWork }));
        // Once on and once off, each while the work runs.
        for (const [to, from] of [
          ["plan", "default"],
          ["default", "plan"],
        ] as const) {
          yield* working(false);
          yield* setPlan(from, `${to}-prepare`);
          yield* working(work);
          const unchanged = yield* setPlan(from, `${to}-same`);
          assert.equal(unchanged._tag, "Success");
          const changed = yield* setPlan(to, `${to}-change`);
          assert.equal(changed._tag, refused ? "Failure" : "Success");
          if (refused) assert.include(JSON.stringify(changed), "Plan mode cannot change now");
          const after = yield* scenario.projection;
          assert.equal(after.thread.interactionMode, refused ? from : to);
          // The session and its work stay, whether the change was refused or not.
          assert.equal((yield* Ref.get(scenario.state)).closedSessionCount, 0);
        }
        // The same case refuses or takes a permission change.
        const permission = yield* Effect.exit(scenario.applyMode("approval-required"));
        assert.equal(permission._tag, refused ? "Failure" : "Success");
      }).pipe(Effect.provide(scenario.layer));
    }),
);

it.live("refuses only a stricter level while work would keep the wider one", () =>
  Effect.gen(function* () {
    const scenario = yield* runtimeModeScenario("work-keeps-level", pooledCapabilities);
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      yield* Ref.update(scenario.state, (current) => ({
        ...current,
        workKeepsAccessLevel: true as const,
      }));
      yield* scenario.create;
      yield* scenario.until(
        (event) => event.type === "run.updated" && event.payload.status === "completed",
        scenario.send("first", { model: seedSelection.model }),
      );
      const threadId = (yield* scenario.projection).thread.id;
      const setPlan = (interactionMode: "plan" | "default", id: string) =>
        orchestrator.dispatch({
          type: "thread.interaction-mode.set",
          commandId: CommandId.make(`command:${threadId}:${id}`),
          threadId,
          interactionMode,
        });
      const working = (backgroundWork: boolean) =>
        Ref.update(scenario.state, (current) => ({ ...current, backgroundWork }));
      const modes = scenario.projection.pipe(
        Effect.map(({ thread }) => [thread.runtimeMode, thread.interactionMode]),
      );

      yield* working(true);
      const stricter = yield* Effect.exit(scenario.applyMode("auto"));
      assert.include(JSON.stringify(stricter), "still running background agents or commands");
      const plan = yield* Effect.exit(setPlan("plan", "plan-during-work"));
      assert.include(JSON.stringify(plan), "Plan mode cannot change now");
      assert.include(JSON.stringify([stricter, plan]), "press Stop");
      yield* Ref.update(scenario.state, (current) => ({
        ...current,
        workBeyondStop: true as const,
      }));
      const unreachable = JSON.stringify(
        yield* Effect.exit(scenario.applyMode("auto-accept-edits")),
      );
      assert.include(unreachable, "restart Weavewing");
      assert.notInclude(unreachable, "press Stop");
      assert.deepEqual(yield* modes, ["full-access", "default"]);

      yield* working(false);
      yield* scenario.applyMode("approval-required");
      yield* setPlan("plan", "plan-when-idle");
      assert.deepEqual(yield* modes, ["approval-required", "plan"]);

      yield* working(true);
      yield* scenario.applyMode("full-access");
      yield* setPlan("default", "plan-off-during-work");
      assert.deepEqual(yield* modes, ["full-access", "default"]);
      assert.equal((yield* Ref.get(scenario.state)).closedSessionCount, 0);
    }).pipe(Effect.provide(scenario.layer));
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
            decision: "accept",
            byUser: true,
          }),
        );
        return [yield* scenario.projection, respondError] as const;
      }).pipe(Effect.provide(scenario.layer));

      assert.equal(after.runtimeRequests[0]?.status, "cancelled");
      assert.equal(respondFailure._tag, "OrchestratorDispatchError");
    }),
);

it.live(
  "stop-and-queue runtime-mode downgrade cancels pending runtime requests in the same commit",
  () =>
    Effect.gen(function* () {
      const stopAndQueueCapabilities: OrchestrationV2ProviderCapabilities = {
        ...fixedModeCapabilities,
        turns: {
          ...fixedModeCapabilities.turns,
          supportsActiveSteering: false,
          supportsSteeringByInterruptRestart: false,
          supportsInterrupt: true,
          supportsQueuedMessages: true,
        },
      };
      const scenario = yield* runtimeModeScenario(
        "stop-queue-cancel-pending-req",
        stopAndQueueCapabilities,
      );
      const releaseInterrupt = yield* Deferred.make<void>();
      const [applyEvents, beforeDrain, respondFailure] = yield* Effect.gen(function* () {
        const eventSink = yield* EventSink.EventSinkV2;
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        yield* scenario.create;
        yield* scenario.untilTurnRuns(scenario.send("first"));
        const running = yield* scenario.projection;
        const run = running.runs[0]!;
        const providerTurn = running.providerTurns[0]!;
        const requestId = RuntimeRequestId.make("request:stop-queue-cancel-pending-req:1");
        const now = yield* DateTime.now;
        yield* eventSink.write({
          events: [
            {
              id: EventId.make("event:stop-queue-cancel-pending-req:request"),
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
        yield* Ref.update(scenario.state, (current) => ({
          ...current,
          holdInterruptTurn: releaseInterrupt,
        }));
        // Dispatch Apply directly without draining while the provider interrupt is held so
        // settlement cannot cancel the pending request before these assertions run.
        const applied = yield* orchestrator.dispatch({
          type: "thread.runtime-mode.apply",
          commandId: CommandId.make("command:stop-queue-cancel-pending-req:apply"),
          threadId: running.thread.id,
          runtimeMode: "approval-required",
        });
        const immediatelyAfter = yield* scenario.projection;
        const respondError = yield* Effect.flip(
          orchestrator.dispatch({
            type: "runtime-request.respond",
            commandId: CommandId.make("command:stop-queue-cancel-pending-req:respond"),
            threadId: running.thread.id,
            requestId,
            decision: "accept",
            byUser: true,
          }),
        );
        return [applied.storedEvents, immediatelyAfter, respondError] as const;
      }).pipe(
        Effect.ensuring(Deferred.succeed(releaseInterrupt, undefined)),
        Effect.provide(scenario.layer),
      );

      assert.equal(beforeDrain.runs[0]?.status, "running");
      assert.isTrue(
        applyEvents.some(
          ({ event }) =>
            event.type === "runtime-request.updated" && event.payload.status === "cancelled",
        ),
      );
      assert.equal(beforeDrain.runtimeRequests[0]?.status, "cancelled");
      assert.equal(respondFailure._tag, "OrchestratorDispatchError");
    }),
);

it.live(
  "a read-only /goal command carrying a downgraded access level stops the running wider turn",
  () =>
    Effect.gen(function* () {
      const scenario = yield* runtimeModeScenario("goal-readonly-downgrade", pooledCapabilities);
      yield* Effect.gen(function* () {
        yield* scenario.create;
        yield* scenario.untilTurnRuns(scenario.send("first"));
        yield* scenario.untilTurnRuns(
          scenario.send("second", {
            text: "/goal status",
            runtimeMode: "approval-required",
            deliveryIntent: "auto",
          }),
        );
      }).pipe(Effect.provide(scenario.layer));

      const captured = yield* Ref.get(scenario.state);
      assert.equal(captured.interruptedTurnIds?.length, 1);
      assert.deepEqual(
        captured.started.map((turn) => [turn.text, turn.runtimeMode]),
        [
          ["first", "full-access"],
          ["/goal status", "approval-required"],
        ],
      );
    }),
);

it.live(
  "a /goal command carrying a downgraded access level fails if the running turn cannot be interrupted",
  () =>
    Effect.gen(function* () {
      const nonInterruptibleCapabilities: OrchestrationV2ProviderCapabilities = {
        ...pooledCapabilities,
        turns: {
          ...pooledCapabilities.turns,
          supportsInterrupt: false,
          supportsSteeringByInterruptRestart: false,
          supportsQueuedMessages: true,
        },
      };
      const scenario = yield* runtimeModeScenario(
        "goal-uninterruptible-downgrade",
        nonInterruptibleCapabilities,
      );
      const [failure, after] = yield* Effect.gen(function* () {
        yield* scenario.create;
        yield* scenario.untilTurnRuns(scenario.send("first"));
        const err = yield* Effect.flip(
          scenario.send("second", {
            text: "/goal finish the task",
            runtimeMode: "approval-required",
            deliveryIntent: "auto",
          }),
        );
        return [err, yield* scenario.projection] as const;
      }).pipe(Effect.provide(scenario.layer));

      assert.notEqual(failure, undefined);
      assert.equal(after.thread.runtimeMode, "full-access");
      assert.lengthOf(after.runs, 1);
    }),
);
