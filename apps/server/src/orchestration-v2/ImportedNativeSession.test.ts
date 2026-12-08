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
  type OrchestrationV2AppThread,
  type OrchestrationV2ProviderSession,
  type OrchestrationV2ProviderThread,
} from "@weave/contracts";
import * as IdAllocator from "@weave/provider-core/server/IdAllocator";
import * as ProviderAdapter from "@weave/provider-core/server/ProviderAdapter";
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

/** What a stand-in provider was asked to do. */
interface Recorded {
  readonly resumed: Array<string | null>;
  readonly prompts: Array<string>;
}

/**
 * A stand-in provider that ends each turn at once with `turnStatus`. `sessionOnDisk: false`
 * fails every resume, as Claude does for an imported session whose transcript is gone; a fresh
 * session then gets a new native id.
 */
const recordingAdapter = (input: {
  readonly driver: ProviderDriverKind;
  readonly instanceId: ProviderInstanceId;
  readonly recorded: Recorded;
  readonly sessionOnDisk?: boolean;
  readonly turnStatus?: "completed" | "interrupted";
}): ProviderAdapter.ProviderAdapterV2["Service"] => {
  const { driver, instanceId, recorded } = input;
  return {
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
          ensureThread: (threadInput) =>
            Effect.gen(function* () {
              const createdAt = yield* DateTime.now;
              const existing = threadInput.existingProviderThread;
              const nativeThreadId = `fresh:${driver}:${threadInput.threadId}`;
              return {
                id:
                  existing?.id ??
                  ProviderThreadId.make(`provider-thread:${driver}:${threadInput.threadId}`),
                driver,
                providerInstanceId: instanceId,
                providerSessionId: sessionInput.providerSessionId,
                appThreadId: threadInput.threadId,
                ownerNodeId: null,
                nativeThreadRef: { driver, nativeId: nativeThreadId, strength: "strong" },
                nativeConversationHeadRef: null,
                status: "idle",
                firstRunOrdinal: existing?.firstRunOrdinal ?? null,
                lastRunOrdinal: existing?.lastRunOrdinal ?? null,
                handoffIds: existing?.handoffIds ?? [],
                forkedFrom: null,
                ...(existing?.nativeMetadata === undefined
                  ? {}
                  : { nativeMetadata: existing.nativeMetadata }),
                createdAt,
                updatedAt: createdAt,
              } satisfies OrchestrationV2ProviderThread;
            }),
          resumeThread: ({ providerThread }) => {
            recorded.resumed.push(providerThread.nativeThreadRef?.nativeId ?? null);
            return input.sessionOnDisk === false &&
              providerThread.nativeThreadRef?.nativeId === nativeId
              ? unused(`no conversation ${nativeId} to resume`)
              : Effect.succeed(providerThread);
          },
          startTurn: (turn) =>
            Effect.gen(function* () {
              recorded.prompts.push(turn.message.text);
              const at = yield* DateTime.now;
              const status = input.turnStatus ?? "completed";
              const providerTurnId = ProviderTurnId.make(
                `provider-turn:${driver}:${turn.runOrdinal}`,
              );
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
                      nativeId: `turn:${driver}:${turn.runOrdinal}`,
                      strength: "strong",
                    },
                    ordinal: turn.runOrdinal,
                    status,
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
                  status,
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
  };
};

/** Sends a message and waits for its run to end, then for the work after it. */
const sendAndSettle = (text: string, selection?: { readonly instanceId: ProviderInstanceId }) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
    const sink = yield* EventSink.EventSinkV2;
    const messageId = MessageId.make(`message:${text}`);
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
      commandId: CommandId.make(`command:${text}`),
      threadId,
      messageId,
      text,
      attachments: [],
      ...(selection === undefined
        ? {}
        : { modelSelection: { instanceId: selection.instanceId, model: "gpt-5.4" } }),
      dispatchMode: { type: "start_immediately" },
    });
    yield* worker.drain();
    yield* finished;
    yield* worker.drain();
    return yield* orchestrator.getThreadProjection(threadId);
  });

const layerWith = (adapters: ReadonlyArray<ProviderAdapter.ProviderAdapterV2["Service"]>) =>
  Layer.merge(
    ProviderReplayHarness.layerWithRegistry(
      { name: "imported-native-session" },
      ProviderAdapterRegistry.layerFromAdapters(adapters),
    ),
    NodeServices.layer,
  );

const importedText = "Read the README";

/** The events a handoff writes for a conversation whose Claude session it restored. */
const handedOffThread = (worktreePath: string) =>
  Effect.gen(function* () {
    const at = yield* DateTime.now;
    const providerThread = {
      ...importedProviderThread({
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
      }),
      nativeMetadata: { importedHistory: true as const },
    };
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
        ...[importedText, "It says hello."].flatMap((text, index) =>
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

it.effect("resumes a carried Claude session without replaying the imported text into it", () => {
  const recorded: Recorded = { resumed: [], prompts: [] };
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    yield* handedOffThread(
      yield* fileSystem.makeTempDirectoryScoped({ prefix: "weave-imported-" }),
    );

    const projection = yield* sendAndSettle("Continue from here.");

    assert.deepStrictEqual(recorded.resumed, [nativeId]);
    assert.deepStrictEqual(recorded.prompts, ["Continue from here."]);
    assert.deepStrictEqual(projection.contextHandoffs, []);
    assert.strictEqual(projection.runs.at(-1)?.status, "completed");
    assert.strictEqual(
      projection.runs.at(-1)?.providerThreadId,
      projection.thread.activeProviderThreadId,
    );
  }).pipe(
    Effect.scoped,
    Effect.provide(layerWith([recordingAdapter({ driver, instanceId, recorded })])),
  );
});

it.effect("gives the imported text to a fresh session when the carried one is gone", () => {
  const recorded: Recorded = { resumed: [], prompts: [] };
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    yield* handedOffThread(
      yield* fileSystem.makeTempDirectoryScoped({ prefix: "weave-imported-" }),
    );

    const projection = yield* sendAndSettle("Continue from here.");

    assert.deepStrictEqual(recorded.resumed, [nativeId]);
    assert.strictEqual(projection.runs.at(-1)?.status, "completed");
    assert.include(recorded.prompts.join("\n"), importedText);
  }).pipe(
    Effect.scoped,
    Effect.provide(
      layerWith([recordingAdapter({ driver, instanceId, recorded, sessionOnDisk: false })]),
    ),
  );
});

it.effect("switching back to a carried session sends it no imported text", () => {
  const claude: Recorded = { resumed: [], prompts: [] };
  const codex: Recorded = { resumed: [], prompts: [] };
  const codexInstance = ProviderInstanceId.make("codex");
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    yield* handedOffThread(
      yield* fileSystem.makeTempDirectoryScoped({ prefix: "weave-imported-" }),
    );

    // The turn on another provider ends without completing, so no run has completed yet.
    yield* sendAndSettle("Try it on Codex.", { instanceId: codexInstance });
    const projection = yield* sendAndSettle("Back on Claude.", { instanceId });

    // Codex has no session holding the import, so it got the text.
    assert.include(codex.prompts.join("\n"), importedText);
    assert.deepStrictEqual(claude.resumed, [nativeId]);
    assert.notInclude(claude.prompts.join("\n"), importedText);
    assert.strictEqual(projection.runs.at(-1)?.status, "completed");
  }).pipe(
    Effect.scoped,
    Effect.provide(
      layerWith([
        recordingAdapter({ driver, instanceId, recorded: claude }),
        recordingAdapter({
          driver: ProviderDriverKind.make("codex"),
          instanceId: codexInstance,
          recorded: codex,
          turnStatus: "interrupted",
        }),
      ]),
    ),
  );
});
