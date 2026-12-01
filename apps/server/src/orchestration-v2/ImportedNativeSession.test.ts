import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderTurnId,
  ThreadId,
  type OrchestrationV2AppThread,
  type OrchestrationV2ProviderSession,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";

import { importedProviderThread } from "../project/AgentSessionImporter.ts";
import { ClaudeProviderCapabilitiesV2 } from "./Adapters/ClaudeAdapterV2.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as EventSink from "./EventSink.ts";
import { importedMessageEvents } from "./importedHistory.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";

const driver = ProviderDriverKind.make("claudeAgent");
const instanceId = ProviderInstanceId.make("claudeAgent");
const nativeId = "5f0e2a4c-1b3d-4e5f-8a6b-7c8d9e0f1a2b";
const threadId = ThreadId.make("thread:handoff:imported");
const modelSelection = { instanceId, model: "claude-opus-5-5" };

/** What the stand-in Claude was asked to do. */
interface Recorded {
  readonly resumed: Array<string | null>;
  readonly prompts: Array<string>;
}

/** A Claude stand-in that resumes any session it is given and completes each turn at once. */
const recordingAdapter = (recorded: Recorded): ProviderAdapter.ProviderAdapterV2["Service"] => ({
  instanceId,
  driver,
  getCapabilities: () => Effect.succeed(ClaudeProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
  openSession: (sessionInput) =>
    Effect.gen(function* () {
      const events = yield* PubSub.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
      const now = yield* DateTime.now;
      const providerSession: OrchestrationV2ProviderSession = {
        id: sessionInput.providerSessionId,
        driver,
        providerInstanceId: instanceId,
        status: "ready",
        cwd: sessionInput.runtimePolicy.cwd ?? "",
        model: modelSelection.model,
        capabilities: ClaudeProviderCapabilitiesV2,
        createdAt: now,
        updatedAt: now,
        lastError: null,
      };
      const unused = (detail: string) =>
        Effect.fail(new ProviderAdapter.ProviderAdapterProtocolError({ driver, detail }));
      return {
        instanceId,
        driver,
        providerSessionId: sessionInput.providerSessionId,
        providerSession,
        events: Stream.fromPubSub(events),
        ensureThread: () => unused("an imported session is resumed, never created"),
        resumeThread: ({ providerThread }) =>
          Effect.sync(() => {
            recorded.resumed.push(providerThread.nativeThreadRef?.nativeId ?? null);
            return providerThread;
          }),
        startTurn: (turn) =>
          Effect.gen(function* () {
            recorded.prompts.push(turn.message.text);
            const at = yield* DateTime.now;
            const providerTurnId = ProviderTurnId.make(`provider-turn:${turn.runOrdinal}`);
            yield* PubSub.publishAll(events, [
              {
                type: "provider_turn.updated",
                driver,
                providerTurn: {
                  id: providerTurnId,
                  providerThreadId: turn.providerThread.id,
                  nodeId: turn.rootNodeId,
                  runAttemptId: turn.attemptId,
                  nativeTurnRef: {
                    driver,
                    nativeId: `turn:${turn.runOrdinal}`,
                    strength: "strong",
                  },
                  ordinal: turn.runOrdinal,
                  status: "completed",
                  startedAt: at,
                  completedAt: at,
                },
              },
              {
                type: "turn.terminal",
                driver,
                providerThreadId: turn.providerThread.id,
                providerTurnId,
                runOrdinal: turn.runOrdinal,
                status: "completed",
                failure: null,
                threadDisposition: "reusable",
              },
            ] satisfies ReadonlyArray<ProviderAdapter.ProviderAdapterV2Event>);
          }),
        steerTurn: () => Effect.void,
        interruptTurn: () => Effect.void,
        respondToRuntimeRequest: () => Effect.void,
        readThreadSnapshot: () => unused("readThreadSnapshot"),
        rollbackThread: () => unused("rollbackThread"),
        forkThread: () => unused("forkThread"),
      };
    }),
});

/** The events a handoff writes for a conversation whose Claude session it restored. */
const handedOffThread = (worktreePath: string) =>
  Effect.gen(function* () {
    const at = yield* DateTime.now;
    const providerThread = importedProviderThread({
      id: IdAllocator.derive.providerThread({
        driver,
        providerInstanceId: instanceId,
        nativeThreadId: nativeId,
      }),
      appThreadId: threadId,
      driver,
      providerInstanceId: instanceId,
      nativeThreadId: nativeId,
      createdAt: at,
      updatedAt: at,
    });
    const thread: OrchestrationV2AppThread = {
      id: threadId,
      projectId: ProjectId.make("project:handoff"),
      title: "Ship the handoff",
      providerInstanceId: instanceId,
      modelSelection,
      runtimeMode: "approval-required",
      interactionMode: "default",
      branch: "feature",
      worktreePath,
      linkedPullRequest: null,
      branchPullRequest: null,
      activeProviderThreadId: providerThread.id,
      historyOrigin: "v1_import",
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
      forkedFrom: null,
      createdBy: "user",
      creationSource: "server",
      createdAt: at,
      updatedAt: at,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      unsettledAt: null,
      snoozedUntil: null,
      snoozedAt: null,
      pinnedAt: null,
      lastVisitedAt: null,
      deletedAt: null,
    };
    yield* (yield* EventSink.EventSinkV2).write({
      events: [
        {
          id: EventId.make("handoff:created"),
          type: "thread.created",
          threadId,
          providerInstanceId: instanceId,
          occurredAt: at,
          payload: thread,
        },
        ...["Read the README", "It says hello."].flatMap((text, index) =>
          importedMessageEvents({
            prefix: "handoff",
            threadId,
            index,
            message: {
              role: index === 0 ? "user" : "assistant",
              text,
              createdAt: DateTime.formatIso(at),
            },
          }),
        ),
        {
          id: EventId.make("handoff:native-session"),
          type: "provider-thread.updated",
          threadId,
          driver,
          providerInstanceId: instanceId,
          occurredAt: at,
          payload: providerThread,
        },
      ],
    });
  });

it.effect("resumes an imported Claude session without replaying the imported text into it", () => {
  const recorded: Recorded = { resumed: [], prompts: [] };
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const worktreePath = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-imported-" });
    yield* handedOffThread(worktreePath);
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
    const sink = yield* EventSink.EventSinkV2;
    const messageId = MessageId.make("message:next");
    const afterSequence = yield* sink.latestSequence();
    const finished = sink.stream({ afterSequence }).pipe(
      Stream.map(({ event }) => event),
      Stream.filter(
        (event) =>
          event.type === "run.updated" &&
          event.payload.userMessageId === messageId &&
          event.payload.status !== "queued" &&
          event.payload.status !== "running",
      ),
      Stream.runHead,
    );

    yield* orchestrator.dispatch({
      type: "message.dispatch",
      origin: { kind: "user" as const },
      createdBy: "user",
      creationSource: "web",
      commandId: CommandId.make("command:next"),
      threadId,
      messageId,
      text: "Continue from here.",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
    });
    yield* worker.drain();
    yield* finished;
    yield* worker.drain();

    assert.deepStrictEqual(recorded.resumed, [nativeId]);
    assert.deepStrictEqual(recorded.prompts, ["Continue from here."]);
    const projection = yield* orchestrator.getThreadProjection(threadId);
    assert.deepStrictEqual(projection.contextHandoffs, []);
    assert.strictEqual(projection.runs.at(-1)?.status, "completed");
    assert.strictEqual(
      projection.runs.at(-1)?.providerThreadId,
      projection.thread.activeProviderThreadId,
    );
  }).pipe(
    Effect.scoped,
    Effect.provide(
      Layer.merge(
        ProviderReplayHarness.layerWithRegistry(
          { name: "imported-native-session" },
          ProviderAdapterRegistry.layerFromAdapters([recordingAdapter(recorded)]),
        ),
        NodeServices.layer,
      ),
    ),
  );
});
