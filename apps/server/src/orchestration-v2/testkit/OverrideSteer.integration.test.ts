import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  ThreadId,
  type OrchestrationV2DomainEvent,
} from "@weave/contracts";
import * as ProviderAdapter from "@weave/provider-core/server/ProviderAdapter";
import { checkpointWorkspace } from "@weave/provider-testing/replayWorkspace";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import * as Decisions from "../../decisions/Decisions.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ServerSettings from "../../serverSettings.ts";
import { steerOverride } from "../../threadRecord/overrideSteering.ts";
import * as ThreadRecord from "../../threadRecord/ThreadRecord.ts";
import { CodexProviderCapabilitiesV2 } from "../Adapters/CodexAdapterV2.ts";
import * as CommandReceiptStore from "../CommandReceiptStore.ts";
import * as EffectWorker from "../EffectWorker.ts";
import * as EventSink from "../EventSink.ts";
import * as Orchestrator from "../Orchestrator.ts";
import * as ProviderAdapterRegistry from "../ProviderAdapterRegistry.ts";
import * as ThreadManagementService from "../ThreadManagementService.ts";
import * as ProviderReplayHarness from "./ProviderReplayHarness.ts";

const driver = ProviderDriverKind.make("codex");
const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "test-model" };
const otherInstanceId = ProviderInstanceId.make("claudeAgent");
const projectId = ProjectId.make("project:override-steer");
const OVERRIDE = "Push no commits to shared branches until the release is cut.";

/**
 * A provider whose turns run until the test ends them, recording every start, steer and
 * interrupt it receives.
 */
const harness = Effect.fn("overrideSteerHarness")(function* (name: string) {
  const cwd = yield* checkpointWorkspace(name);
  const events = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
  const started: ProviderAdapter.ProviderAdapterV2TurnInput[] = [];
  const steered: string[] = [];
  const steers: ProviderAdapter.ProviderAdapterV2SteerInput[] = [];
  const interrupted: string[] = [];
  const capabilities = CodexProviderCapabilitiesV2;
  const adapter: ProviderAdapter.ProviderAdapterV2["Service"] = {
    instanceId,
    driver,
    getCapabilities: () => Effect.succeed(capabilities),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
    openSession: (input) =>
      Effect.gen(function* () {
        const now = yield* DateTime.now;
        return {
          instanceId,
          driver,
          providerSessionId: input.providerSessionId,
          providerSession: {
            id: input.providerSessionId,
            driver,
            providerInstanceId: instanceId,
            status: "ready",
            cwd,
            model: modelSelection.model,
            capabilities,
            createdAt: now,
            updatedAt: now,
            lastError: null,
          },
          events: Stream.fromQueue(events),
          ensureThread: ({ threadId }) =>
            Effect.succeed({
              id: ProviderThreadId.make(`provider-thread:${threadId}`),
              driver,
              providerInstanceId: instanceId,
              providerSessionId: input.providerSessionId,
              appThreadId: threadId,
              ownerNodeId: null,
              nativeThreadRef: { driver, nativeId: "native-thread", strength: "strong" },
              nativeConversationHeadRef: null,
              status: "idle",
              firstRunOrdinal: null,
              lastRunOrdinal: null,
              handoffIds: [],
              forkedFrom: null,
              createdAt: now,
              updatedAt: now,
            }),
          resumeThread: ({ providerThread }) => Effect.succeed(providerThread),
          startTurn: (turn) =>
            Effect.gen(function* () {
              started.push(turn);
              yield* Queue.offer(events, {
                type: "provider_turn.updated",
                driver,
                providerTurn: {
                  id: ProviderTurnId.make(`provider-turn:${turn.attemptId}`),
                  providerThreadId: turn.providerThread.id,
                  nodeId: turn.rootNodeId,
                  runAttemptId: turn.attemptId,
                  nativeTurnRef: {
                    driver,
                    nativeId: `native:${turn.attemptId}`,
                    strength: "strong",
                  },
                  ordinal: turn.providerTurnOrdinal,
                  status: "running",
                  startedAt: now,
                  completedAt: null,
                },
              });
            }),
          steerTurn: (input) =>
            Effect.sync(() => {
              steered.push(input.message.text);
              steers.push(input);
            }),
          interruptTurn: (input) =>
            Effect.sync(() => {
              interrupted.push(input.providerTurnId);
            }),
          respondToRuntimeRequest: () => Effect.void,
          readThreadSnapshot: () => Effect.die("unused"),
          rollbackThread: () => Effect.die("unused"),
          forkThread: () => Effect.die("unused"),
        };
      }),
  };
  const database = SqlitePersistence.layerMemory;
  const recordLayer = Decisions.layer.pipe(
    Layer.provideMerge(ThreadRecord.layer),
    Layer.provideMerge(database),
  );
  const runtime = ProviderReplayHarness.layerWithRegistry(
    { name },
    ProviderAdapterRegistry.layerFromAdapters([
      adapter,
      { ...adapter, instanceId: otherInstanceId },
    ]),
    {
      runEffectWorker: false,
      databaseLayer: database,
      threadRecordLayer: recordLayer,
      decisionsLayer: recordLayer,
    },
  );
  const layer = Layer.mergeAll(
    ThreadManagementService.layer.pipe(
      Layer.provideMerge(runtime),
      Layer.provide(ServerSettings.layerTest()),
      Layer.provide(CommandReceiptStore.layer.pipe(Layer.provide(database))),
    ),
    recordLayer,
  );
  return { cwd, events, started, steered, steers, interrupted, layer };
});

type Harness = Effect.Success<ReturnType<typeof harness>>;

const watch = Effect.fn("overrideSteer.watch")(function* (
  predicate: (event: OrchestrationV2DomainEvent) => boolean,
) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  return yield* orchestrator.streamDomainEvents.pipe(
    Stream.filter(predicate),
    Stream.take(1),
    Stream.runDrain,
    Effect.forkScoped({ startImmediately: true }),
  );
});

/** Creates the thread and starts its first turn, which runs until `endTurn`. */
const startThread = Effect.fn("overrideSteer.startThread")(function* (name: string, cwd: string) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
  const threadId = ThreadId.make(`thread:${name}`);
  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make(`create:${name}`),
    threadId,
    projectId,
    title: name,
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: cwd,
    createdBy: "user",
    creationSource: "web",
  });
  const running = yield* watch(
    (event) => event.type === "provider-turn.updated" && event.payload.status === "running",
  );
  yield* send(threadId, "first");
  yield* worker.drain();
  yield* Fiber.join(running);
  return threadId;
});

const send = Effect.fn("overrideSteer.send")(function* (threadId: ThreadId, text: string) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  yield* orchestrator.dispatch({
    type: "message.dispatch",
    origin: { kind: "user" as const },
    commandId: CommandId.make(`send:${threadId}:${text}`),
    threadId,
    messageId: MessageId.make(`message:${threadId}:${text}`),
    text,
    attachments: [],
    dispatchMode: { type: "queue_after_active" },
    createdBy: "user",
    creationSource: "web",
  });
});

/** The provider finishes its running turn, as it may before a steer reaches it. */
const endTurn = Effect.fn("overrideSteer.endTurn")(function* (
  { events, started }: Harness,
  threadId: ThreadId,
) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const current = started.at(-1)!;
  const completed = yield* watch(
    (event) =>
      event.type === "run.updated" &&
      event.payload.id === current.runId &&
      event.payload.status === "completed",
  );
  const turn = (yield* orchestrator.getThreadProjection(threadId)).providerTurns.findLast(
    (candidate) => candidate.runAttemptId === current.attemptId,
  )!;
  yield* Queue.offer(events, {
    type: "provider_turn.updated",
    driver,
    providerTurn: { ...turn, status: "completed", completedAt: yield* DateTime.now },
  });
  yield* Queue.offer(events, {
    type: "turn.terminal",
    driver,
    providerThreadId: turn.providerThreadId,
    providerTurnId: turn.id,
    runOrdinal: current.runOrdinal,
    status: "completed",
    failure: null,
    threadDisposition: "reusable",
  });
  yield* Fiber.join(completed);
});

const applyOverride = Effect.fn("overrideSteer.applyOverride")(function* (threadId: ThreadId) {
  const record = yield* ThreadRecord.ThreadRecord;
  const until = DateTime.formatIso(DateTime.add(yield* DateTime.now, { days: 1 }));
  return yield* record.applyOverride(
    {
      threadId,
      override: { label: "Release freeze", text: OVERRIDE, appliesTo: "Pushes", until },
      reason: "Someone lost commits.",
    },
    threadId,
    Effect.void,
  );
});

/** After the steer, the thread's next ordinary turn is its user's message and still carries it. */
const assertNextTurnCarriesOverride = Effect.fn("overrideSteer.assertNextTurn")(function* (
  { started }: Harness,
  threadId: ThreadId,
) {
  const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
  const before = started.length;
  yield* send(threadId, "next");
  yield* worker.drain();
  assert.lengthOf(started, before + 1);
  const next = started.at(-1)!;
  assert.equal(next.message.messageId, MessageId.make(`message:${threadId}:next`));
  assert.include(next.message.text, OVERRIDE);
});

it.effect(
  "steers an override into a running turn and still delivers it on the next ordinary turn",
  () =>
    Effect.gen(function* () {
      const h = yield* harness("override-steer-delivered");
      yield* Effect.gen(function* () {
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const threadId = yield* startThread("override-steer-delivered", h.cwd);
        const entry = yield* applyOverride(threadId);

        const delivery = yield* steerOverride(entry);
        yield* worker.drain();
        assert.deepEqual(delivery.threads, [{ threadId, outcome: "steered" }]);
        assert.lengthOf(h.steered, 1);
        assert.include(h.steered[0], OVERRIDE);

        yield* endTurn(h, threadId);
        yield* worker.drain();
        assert.lengthOf(h.started, 1);
        assert.deepEqual(h.interrupted, []);
        yield* assertNextTurnCarriesOverride(h, threadId);
      }).pipe(Effect.provide(h.layer));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect(
  "drops an accepted override steer the turn ended before taking, without starting a turn",
  () =>
    Effect.gen(function* () {
      const h = yield* harness("override-steer-late");
      yield* Effect.gen(function* () {
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const threadId = yield* startThread("override-steer-late", h.cwd);
        const entry = yield* applyOverride(threadId);

        // The steer commits into the running turn, and the provider finishes before taking it.
        const delivery = yield* steerOverride(entry);
        assert.deepEqual(delivery.threads, [{ threadId, outcome: "steered" }]);
        yield* endTurn(h, threadId);
        yield* worker.drain();
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        yield* orchestrator.resumeQueuedRuns;
        yield* worker.drain();

        assert.lengthOf(h.started, 1);
        assert.deepEqual(h.steered, []);
        assert.deepEqual(h.interrupted, []);
        const projection = yield* orchestrator.getThreadProjection(threadId);
        assert.isTrue(projection.runs.every((run) => run.status === "completed"));
        yield* assertNextTurnCarriesOverride(h, threadId);
      }).pipe(Effect.provide(h.layer));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect(
  "skips an override steer that would restart a turn running under an older access level",
  () =>
    Effect.gen(function* () {
      const h = yield* harness("override-steer-no-restart");
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const threadId = yield* startThread("override-steer-no-restart", h.cwd);
        // The thread's access level has moved on while its turn still runs under the old one.
        const thread = (yield* orchestrator.getThreadProjection(threadId)).thread;
        yield* (yield* EventSink.EventSinkV2).write({
          events: [
            {
              id: EventId.make("event:override-steer-access-level"),
              type: "thread.runtime-mode-updated",
              threadId,
              occurredAt: yield* DateTime.now,
              payload: { ...thread, runtimeMode: "approval-required" },
            },
          ],
        });
        const entry = yield* applyOverride(threadId);

        const delivery = yield* steerOverride(entry);
        yield* worker.drain();

        assert.deepEqual(delivery.threads, [{ threadId, outcome: "unavailable" }]);
        assert.lengthOf(h.started, 1);
        assert.deepEqual(h.steered, []);
        assert.deepEqual(h.interrupted, []);
        yield* endTurn(h, threadId);
        yield* worker.drain();
        yield* assertNextTurnCarriesOverride(h, threadId);
      }).pipe(Effect.provide(h.layer));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("sends nothing for an override revision that is no longer in force", () =>
  Effect.gen(function* () {
    const h = yield* harness("override-steer-stale");
    yield* Effect.gen(function* () {
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const record = yield* ThreadRecord.ThreadRecord;
      const threadId = yield* startThread("override-steer-stale", h.cwd);
      const entry = yield* applyOverride(threadId);
      const revised = yield* record.updateOverride(
        {
          threadId,
          id: entry.id,
          expectedRevision: entry.revision,
          override: {
            label: "Release freeze",
            text: "Push only release fixes to shared branches.",
            appliesTo: "Pushes",
            until: entry.until!,
          },
          reason: "Release fixes may go in.",
        },
        threadId,
        Effect.void,
      );

      // A retry still holding the first revision, and one of an ended entry, send nothing.
      const stale = yield* steerOverride(entry);
      const ended = yield* record.endOverride(
        { threadId, id: revised.id, expectedRevision: revised.revision, reason: "Cut." },
        threadId,
        Effect.void,
      );
      const afterEnd = yield* steerOverride({ ...revised, state: "active" });
      yield* worker.drain();

      assert.deepEqual(stale.threads, [{ threadId, outcome: "unavailable" }]);
      assert.deepEqual(afterEnd.threads, [{ threadId, outcome: "unavailable" }]);
      assert.equal(ended.state, "retired");
      assert.deepEqual(h.steered, []);
      assert.lengthOf(h.started, 1);
    }).pipe(Effect.provide(h.layer));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect.each([
  { name: "model", selection: { instanceId, model: "picked-model" } },
  { name: "provider", selection: { instanceId: otherInstanceId, model: "picked-model" } },
])(
  "steers a lead's override into its worker without carrying the worker's pending $name pick",
  (pending) =>
    Effect.gen(function* () {
      const h = yield* harness(`override-steer-pending-${pending.name}`);
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const record = yield* ThreadRecord.ThreadRecord;
        const lead = yield* startThread(`lead-${pending.name}`, h.cwd);
        const workerThread = yield* startThread(`worker-${pending.name}`, h.cwd);
        if (pending.name === "model") {
          yield* orchestrator.dispatch({
            type: "thread.model-selection.set",
            commandId: CommandId.make(`pick:${pending.name}`),
            threadId: workerThread,
            modelSelection: pending.selection,
          });
        } else {
          // The picker refuses a provider change during a turn, so the pending switch is
          // written to the thread directly.
          const thread = (yield* orchestrator.getThreadProjection(workerThread)).thread;
          yield* (yield* EventSink.EventSinkV2).write({
            events: [
              {
                id: EventId.make("event:override-steer-pending-provider"),
                type: "thread.provider-switched",
                threadId: workerThread,
                providerInstanceId: otherInstanceId,
                occurredAt: yield* DateTime.now,
                payload: {
                  ...thread,
                  providerInstanceId: otherInstanceId,
                  modelSelection: pending.selection,
                },
              },
            ],
          });
        }
        yield* worker.drain();
        const until = DateTime.formatIso(DateTime.add(yield* DateTime.now, { days: 1 }));
        const entry = yield* record.applyOverride(
          {
            threadId: workerThread,
            override: { label: "Release freeze", text: OVERRIDE, appliesTo: "Pushes", until },
            scope: "project",
            reason: "Someone lost commits.",
          },
          lead,
          Effect.void,
        );

        const delivery = yield* steerOverride(entry, { skipThreadId: lead });
        yield* worker.drain();

        assert.deepEqual(delivery.threads, [{ threadId: workerThread, outcome: "steered" }]);
        assert.deepEqual(
          h.steers.map((steer) => steer.threadId),
          [workerThread],
        );
        assert.isUndefined(h.steers[0]!.modelSelection);
        assert.include(h.steered[0], OVERRIDE);
        assert.lengthOf(h.started, 2);
        assert.deepEqual(h.interrupted, []);
        const projection = yield* orchestrator.getThreadProjection(workerThread);
        assert.deepEqual(projection.thread.modelSelection, pending.selection);
      }).pipe(Effect.provide(h.layer));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
