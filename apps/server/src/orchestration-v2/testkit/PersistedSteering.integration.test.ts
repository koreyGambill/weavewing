import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  type OrchestrationV2MessageDispatchCommand,
  ProjectId,
  ProviderDriverKind,
  ThreadId,
  TurnItemId,
} from "@weave/contracts";
import { checkpointWorkspace } from "@weave/provider-testing/replayWorkspace";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { ClaudeProviderCapabilitiesV2 } from "../Adapters/ClaudeAdapterV2.ts";
import * as EffectWorker from "../EffectWorker.ts";
import { CodexProviderCapabilitiesV2 } from "../Adapters/CodexAdapterV2.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as EventSink from "../EventSink.ts";
import * as Orchestrator from "../Orchestrator.ts";
import * as ProviderAdapterRegistry from "../ProviderAdapterRegistry.ts";
import { CLAUDE_MODEL_SELECTION, CODEX_MODEL_SELECTION } from "./fixtures/shared.ts";
import * as ProviderReplayHarness from "./ProviderReplayHarness.ts";
import { type CapturedTurn, makeTestAdapter, waitForIdle } from "./ScriptedSwitchAdapter.ts";

const correction = "Late correction: ship the violet build instead.";
const threadId = ThreadId.make("thread:persisted-steering");

const scenarios: ReadonlyArray<{ kind: string; mode: string }> = [
  ...(["claudeAgent", "codex"] as const).flatMap((kind) =>
    (["off", "enabled", "refused", "clear"] as const).map((mode) => ({ kind, mode })),
  ),
  { kind: "codex", mode: "injected-retry" },
  { kind: "codex", mode: "overflow" },
];

it.effect.each(scenarios)(
  "$kind persists a steer across compaction and restart ($mode)",
  ({ kind, mode }) =>
    Effect.gen(function* () {
      const driver = ProviderDriverKind.make(kind);
      const isClaude = kind === "claudeAgent";
      const modelSelection = isClaude ? CLAUDE_MODEL_SELECTION : CODEX_MODEL_SELECTION;
      const cwd = yield* checkpointWorkspace(`persisted-steering-${kind}-${mode}`);
      const databaseLayer = SqlitePersistence.layerFromPath(
        `${cwd}/.git/orchestration.sqlite`,
      ).pipe(Layer.provide(NodeServices.layer));
      const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const capturedSteers = yield* Ref.make<ReadonlyArray<string>>([]);
      const nativeThreadGeneration = yield* Ref.make(0);
      const holdFirstTurn = yield* Deferred.make<void>();
      const refuseStarts = yield* Ref.make(0);
      const injectedHistory = yield* Ref.make<ReadonlyArray<unknown>>([]);
      const registry = ProviderAdapterRegistry.layerFromAdapters([
        makeTestAdapter({
          instanceId: modelSelection.instanceId,
          driver,
          capabilities: isClaude ? ClaudeProviderCapabilitiesV2 : CodexProviderCapabilitiesV2,
          modelSelection,
          responseByRunOrdinal: {},
          capturedTurns,
          capturedSteers,
          nativeThreadGeneration,
          holdFirstTurn,
          heldRunningToolCall: { id: TurnItemId.make("item:open"), toolName: "fixture" },
          refuseStarts,
          ...(mode === "injected-retry" ? { injectedHistory } : {}),
          ...(isClaude
            ? {}
            : {
                maxPromptChars: mode === "overflow" ? 2_000 : 100_000,
                refusalCause: new Error("Turn refused"),
              }),
        }),
      ]);
      const runtime = ProviderReplayHarness.layerWithRegistry(
        {
          name: `persisted-steering-${kind}-${mode}`,
          runtimePolicyOverride: {
            cwd,
            approvalPolicy: "never",
            sandboxPolicy: { type: "dangerFullAccess" },
          },
        },
        registry,
        {
          databaseLayer,
          recoverOnStartup: true,
          serverSettings: { chatReplayTokens: mode === "off" ? null : 5_000 },
        },
      );
      const send = Effect.fn("PersistedSteeringTest.send")(function* (
        ordinal: number,
        text: string,
        options: Partial<
          Pick<OrchestrationV2MessageDispatchCommand, "dispatchMode" | "freshContext">
        > = {},
      ) {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          origin: { kind: "user" },
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make(`command:steering:${ordinal}`),
          threadId,
          messageId: MessageId.make(`message:steering:${ordinal}`),
          text,
          attachments: [],
          modelSelection,
          dispatchMode: { type: "queue_after_active" },
          ...options,
        });
        yield* (yield* EffectWorker.OrchestrationEffectWorkerV2).drain();
      });

      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const eventSink = yield* EventSink.EventSinkV2;
        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("command:steering:create"),
          threadId,
          projectId: ProjectId.make("project:steering"),
          title: "Build choice",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: cwd,
        });
        const afterSequence = yield* eventSink.latestSequence();
        yield* send(1, mode === "overflow" ? "x".repeat(900) : "Ship the orange build.");
        yield* eventSink.stream({ afterSequence }).pipe(
          Stream.filter(
            ({ event }) =>
              event.type === "provider-turn.updated" &&
              event.threadId === threadId &&
              event.payload.status === "running",
          ),
          Stream.take(1),
          Stream.runDrain,
        );
        const projection = yield* orchestrator.getThreadProjection(threadId);
        const run = projection.runs[0]!;
        const activeTurn = projection.providerTurns[0]!;
        assert.equal(activeTurn.status, "running");
        yield* TestClock.adjust("1 second");
        yield* send(2, correction, { dispatchMode: { type: "steer_active", targetRunId: run.id } });
        assert.deepEqual(yield* Ref.get(capturedSteers), [correction]);
        yield* TestClock.adjust("1 second");
        const compactedAt = yield* DateTime.now;
        yield* eventSink.write({
          events: [
            {
              id: EventId.make("event:chat-replay:compaction"),
              type: "turn-item.updated",
              threadId,
              runId: run.id,
              nodeId: run.rootNodeId!,
              occurredAt: compactedAt,
              payload: {
                id: TurnItemId.make("item:chat-replay:compaction"),
                threadId,
                runId: run.id,
                nodeId: run.rootNodeId,
                providerThreadId: run.providerThreadId,
                providerTurnId: activeTurn.id,
                nativeItemRef: null,
                parentItemId: null,
                ordinal: 1_000,
                status: "completed",
                title: null,
                startedAt: compactedAt,
                completedAt: compactedAt,
                updatedAt: compactedAt,
                type: "compaction",
                driver: driver,
              },
            },
          ],
        });
      }).pipe(Effect.provide(runtime));

      yield* TestClock.adjust("1 second");
      yield* Effect.gen(function* () {
        if (mode === "refused" || mode === "injected-retry") {
          yield* Ref.set(refuseStarts, mode === "injected-retry" ? 2 : 1);
          yield* send(3, "First refused prompt.");
          yield* waitForIdle(threadId);
          assert.lengthOf(yield* Ref.get(capturedTurns), 1);
          yield* TestClock.adjust("1 second");
        }
        if (mode === "injected-retry") {
          yield* send(6, "Second refused prompt.");
          yield* waitForIdle(threadId);
          assert.lengthOf(yield* Ref.get(capturedTurns), 1);
          const projection = yield* (yield* Orchestrator.OrchestratorV2).getThreadProjection(
            threadId,
          );
          const delivered = projection.contextHandoffs.at(-1)!;
          assert.equal(delivered.delivery?.status, "injected");
          const at = yield* DateTime.now;
          yield* (yield* EventSink.EventSinkV2).write({
            events: [
              {
                id: EventId.make("event:retry:prior-handoff-range"),
                type: "context-handoff.updated",
                threadId,
                runId: delivered.targetRunId,
                occurredAt: at,
                payload: {
                  ...delivered,
                  coveredRunOrdinals: { ...delivered.coveredRunOrdinals, from: 1 },
                },
              },
            ],
          });
          yield* TestClock.adjust("1 second");
        }
        yield* send(4, "Continue.", mode === "clear" ? { freshContext: true } : {});
        yield* waitForIdle(threadId);
        const turns = yield* Ref.get(capturedTurns);
        const continued = turns.at(-1)!;
        if (mode === "clear") {
          assert.notEqual(continued.nativeThreadId, turns[0]!.nativeThreadId);
        } else {
          assert.equal(continued.nativeThreadId, turns[0]!.nativeThreadId);
        }
        const firstContinue = continued.text;
        assert.isTrue(firstContinue.endsWith("Continue."));
        assert.equal(
          firstContinue.split(correction).length - 1,
          mode === "off" || mode === "clear" ? 0 : 1,
        );

        if (mode === "overflow") {
          assert.isAtMost(firstContinue.length, 2_000);
          assert.notInclude(firstContinue, "x".repeat(900));
        }
        if (mode === "injected-retry") {
          const projection = yield* (yield* Orchestrator.OrchestratorV2).getThreadProjection(
            threadId,
          );
          assert.deepEqual(projection.contextHandoffs.at(-1)?.coveredRunOrdinals, {
            from: projection.runs.at(-2)!.ordinal,
            to: projection.runs.at(-2)!.ordinal,
          });
          const history = JSON.stringify(yield* Ref.get(injectedHistory));
          assert.equal(history.split("First refused prompt.").length - 1, 1);
          assert.equal(history.split("Second refused prompt.").length - 1, 1);
          assert.notInclude(history, correction);
        }

        yield* send(5, "Continue again.");
        yield* waitForIdle(threadId);
        const secondContinue = (yield* Ref.get(capturedTurns)).at(-1)!.text;
        assert.isTrue(secondContinue.endsWith("Continue again."));
        assert.notInclude(secondContinue, correction);
      }).pipe(Effect.provide(runtime));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
