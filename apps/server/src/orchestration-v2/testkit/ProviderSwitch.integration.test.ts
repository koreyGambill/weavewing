import { readChatReplaySource } from "../ChatReplay.ts";
import { chatReplayPreview } from "../chatReplayDelivery.ts";
import type { CodexCompactionOverride } from "@weave/contracts";
import { codexHandoffWindow } from "../../provider/CodexHandoffWindow.ts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, vi } from "vite-plus/test";
import {
  estimateTextTokens,
  historyResponseItems,
} from "@weave/provider-core/server/handoffBudget";
import { quotedText } from "@weave/provider-core/server/quotedText";
import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  type ChatAttachment,
  ChatAttachmentId,
  EventId,
  MessageId,
  type ModelSelection,
  type OrchestrationV2Command,
  type OrchestrationV2ContextCarry,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ThreadProjection,
  ProjectId,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  ScheduledTaskId,
  TextGenerationError,
  ThreadId,
  type ThreadToolOverrides,
  TurnItemId,
  ProviderDriverKind,
} from "@weave/contracts";
import { derivePendingBackgroundWork } from "@weave/shared/orchestrationV2PendingBackgroundWork";
import * as DateTime from "effect/DateTime";
import * as Digest from "effect/crypto/Digest";
import * as Deferred from "effect/Deferred";
import * as Cause from "effect/Cause";
import * as Exit from "effect/Exit";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as Tracer from "effect/Tracer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { CommandPolicyCapabilityUnsupportedError } from "../CommandPolicy.ts";
import {
  ClaudeAgentSdkQueryRunnerError,
  ClaudeAppendSystemPromptFileError,
  ClaudeBackgroundWorkBlocksQueryReplacementError,
  ClaudeProviderCapabilitiesV2,
} from "../Adapters/ClaudeAdapterV2.ts";
import {
  CodexProviderCapabilitiesV2,
  canReuseCodexContextUsage,
} from "../Adapters/CodexAdapterV2.ts";
import { AcpProviderCapabilitiesV2 } from "@weave/provider-acp/server/adapter";
import {
  type ContextHandoffRenderedPayload,
  deliveredItemIds,
  fingerprintHandoffPayload,
} from "../ContextHandoffDelivery.ts";
import { importedMessageEvents } from "../importedHistory.ts";
import * as EventSink from "../EventSink.ts";
import * as EventStore from "../EventStore.ts";
import * as LegacyV1ThreadImporter from "../legacy/LegacyV1ThreadImporter.ts";
import * as Orchestrator from "../Orchestrator.ts";
import * as CommandReceiptStore from "../CommandReceiptStore.ts";
import * as ThreadManagementService from "../ThreadManagementService.ts";
import { projectThreadProjectionForWire } from "../WireProjection.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as TextGeneration from "../../textGeneration/TextGeneration.ts";
import * as EffectWorker from "../EffectWorker.ts";
import * as EffectOutbox from "../EffectOutbox.ts";
import * as ProjectionReplay from "./ProjectionReplay.ts";
import * as ProjectionStore from "../ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../ProviderAdapterRegistry.ts";
import * as ProviderTurnStart from "../ProviderTurnStartService.ts";
import * as ProviderSwitchConsent from "../ProviderSwitchConsent.ts";
import { readPendingProviderSwitch } from "../PendingProviderSwitch.ts";
import { createPendingAttachmentId } from "../../attachmentStore.ts";
import * as ServerConfig from "../../config.ts";
import * as DocumentText from "../../provider/DocumentText.ts";
import { ThreadWorkspace } from "../../threadWorkspace/ThreadWorkspace.ts";
import { ProviderSessionManagerV2 } from "../ProviderSessionManager.ts";
import { makeProviderFailure } from "@weave/provider-core/server/failure";
import {
  CLAUDE_MODEL_SELECTION,
  CODEX_MODEL_SELECTION,
  GROK_MODEL_SELECTION,
} from "./fixtures/shared.ts";
import * as ProviderReplayHarness from "./ProviderReplayHarness.ts";
import {
  type CapturedTurn,
  makeTestAdapter,
  unimplemented,
  waitForIdle,
} from "./ScriptedSwitchAdapter.ts";
import { checkpointWorkspace } from "@weave/provider-testing/replayWorkspace";
import { unattributed } from "../../profiles/wordsOf.testkit.ts";
import * as ProviderAdapter from "@weave/provider-core/server/ProviderAdapter";

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const threadId = ThreadId.make("thread:provider-switch");
const projectId = ProjectId.make("project:provider-switch");
const CODEX_DRIVER = ProviderDriverKind.make("codex");
const CLAUDE_DRIVER = ProviderDriverKind.make("claudeAgent");
const GROK_DRIVER = ProviderDriverKind.make("acp");

// Same tag as the adapter's unexported error raised when Claude never answers setMcpServers.
class ClaudeMcpRegistrationTimeoutError extends Schema.TaggedError<ClaudeMcpRegistrationTimeoutError>()(
  "ClaudeMcpRegistrationTimeoutError",
  {},
) {}

it.live("delivers new side-chat excerpts once to the main chat and keeps explicit refresh", () =>
  Effect.gen(function* () {
    const cwd = yield* checkpointWorkspace("side-chat-auto-context");
    const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
    const child = ThreadId.make("side-chat-auto-child");
    const failStartOnce = yield* Ref.make(false);
    const failSessionOpen = yield* Ref.make(false);
    const releaseRunningStartFailure = yield* Deferred.make<void>();
    const heldTurn = yield* Deferred.make<void>();
    const releaseHeldTurn = yield* Deferred.make<void>();
    const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
      makeTestAdapter({
        instanceId: CODEX_MODEL_SELECTION.instanceId,
        driver: CODEX_DRIVER,
        capabilities: CodexProviderCapabilitiesV2,
        modelSelection: CODEX_MODEL_SELECTION,
        responseByRunOrdinal: {},
        responseByThreadId: {
          [threadId]: { 2: "New main chat result" },
          [child]: {
            1: "Branch result",
            3: "A later branch result",
            4: "Historical branch excerpt",
            5: "Fresh branch excerpt",
          },
        },
        capturedTurns,
        failStartOnce,
        failSessionOpen,
        releaseRunningStartFailure,
        holdRunOrdinal: 11,
        holdFirstTurn: heldTurn,
        releaseFirstTurn: releaseHeldTurn,
      }),
    ]);
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const submit = (
        target: ThreadId,
        prompt: string,
        refreshSideChatContext = false,
        freshContext = false,
        mode: "start_immediately" | "queue_after_active" = "start_immediately",
      ) =>
        orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(prompt),
          threadId: target,
          messageId: MessageId.make(prompt),
          text: prompt,
          attachments: [],
          origin: { kind: "user" },
          createdBy: "user",
          creationSource: "web",
          dispatchMode: { type: mode },
          refreshSideChatContext,
          freshContext,
        });
      const dispatch = Effect.fn("SideChatContextTest.dispatch")(function* (
        target: ThreadId,
        prompt: string,
        refreshSideChatContext = false,
        freshContext = false,
      ) {
        yield* submit(target, prompt, refreshSideChatContext, freshContext);
        const settled = yield* waitForIdle(target);
        yield* worker.drain();
        return settled.runs.at(-1)?.status;
      });
      const send = Effect.fn("SideChatContextTest.send")(function* (
        target: ThreadId,
        prompt: string,
        refreshSideChatContext = false,
      ) {
        assert.equal(yield* dispatch(target, prompt, refreshSideChatContext), "completed");
        const turn = (yield* Ref.get(capturedTurns)).at(-1);
        assert.equal(turn?.threadId, target);
        return turn!.text;
      });
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("side-chat-auto-create"),
        threadId,
        projectId,
        title: "Main chat",
        modelSelection: CODEX_MODEL_SELECTION,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      yield* orchestrator.dispatch({
        type: "thread.fork",
        commandId: CommandId.make("side-chat-auto-fork"),
        sourceThreadId: threadId,
        targetThreadId: child,
        sourcePoint: { type: "latest_stable" },
        sideChat: true,
        createdBy: "user",
        creationSource: "web",
      });
      assert.equal(yield* send(threadId, "Before branch activity"), "Before branch activity");
      yield* send(child, "Investigate the branch");
      const first = yield* send(threadId, "Use the branch result");
      assert.include(first, '"text":"Branch result"');
      assert.match(first, /User message:\nUse the branch result$/);
      assert.equal(yield* send(threadId, "Keep going"), "Keep going");
      assert.equal(yield* send(child, "Ordinary side chat prompt"), "Ordinary side chat prompt");
      const explicit = yield* send(child, "Refresh the side chat", true);
      assert.include(explicit, '"text":"New main chat result"');
      yield* Ref.set(failStartOnce, true);
      const eventSink = yield* EventSink.EventSinkV2;
      const afterSequence = yield* eventSink.latestSequence();
      const refusing = yield* dispatch(threadId, "Prompt the provider refused").pipe(
        Effect.forkChild,
      );
      const [starting] = yield* eventSink.stream({ afterSequence }).pipe(
        Stream.map(({ event }) =>
          event.type === "provider-turn.updated" &&
          event.threadId === threadId &&
          event.payload.status === "running"
            ? event.payload
            : undefined,
        ),
        Stream.filter((turn) => turn !== undefined),
        Stream.take(1),
        Stream.runCollect,
      );
      assert.isDefined(starting);
      yield* Deferred.succeed(releaseRunningStartFailure, undefined);
      assert.equal(yield* Fiber.join(refusing), "failed");
      const afterRefusal = yield* orchestrator.getThreadProjection(threadId);
      assert.isTrue(afterRefusal.providerTurns.some((turn) => turn.id === starting.id));
      const later = yield* send(threadId, "Use the later result");
      assert.include(later, '"text":"A later branch result"');
      assert.notInclude(later, '"text":"Branch result"');

      const beforeRewind = yield* orchestrator.getThreadProjection(threadId);
      const checkpoint = beforeRewind.checkpoints.find((entry) => entry.appRunOrdinal === 3)!;
      const beforeRollback = yield* eventSink.latestSequence();
      yield* orchestrator.dispatch({
        type: "checkpoint.rollback",
        commandId: CommandId.make("side-chat-auto-rewind"),
        threadId,
        checkpointId: checkpoint.id,
        scopeId: checkpoint.scopeId,
        restoreFiles: false,
      });
      const [rollback] = yield* eventSink.stream({ afterSequence: beforeRollback }).pipe(
        Stream.filter(
          ({ event }) =>
            event.threadId === threadId &&
            ((event.type === "run.updated" && event.payload.status === "rolled_back") ||
              (event.type === "thread.metadata-updated" && event.payload.rollbackFailure != null)),
        ),
        Stream.take(1),
        Stream.runCollect,
      );
      assert.equal(
        rollback?.event.type,
        "run.updated",
        rollback?.event.type === "thread.metadata-updated"
          ? rollback.event.payload.rollbackFailure?.message
          : undefined,
      );
      yield* worker.drain();
      const replay = yield* send(threadId, "Use the later result after rewind");
      assert.include(replay, '"text":"A later branch result"');

      yield* send(child, "Before fresh context");
      assert.equal(yield* dispatch(threadId, "Start fresh", false, true), "completed");
      yield* send(child, "After fresh context");
      const fresh = yield* send(threadId, "Continue the fresh conversation");
      assert.include(fresh, '"text":"Fresh branch excerpt"');
      assert.notInclude(fresh, '"text":"Historical branch excerpt"');

      yield* send(child, "A result to refresh explicitly");
      const rootRefresh = yield* send(threadId, "Refresh main chat", true);
      assert.include(rootRefresh, '"text":"A result to refresh explicitly"');
      assert.equal(yield* send(threadId, "Continue after refresh"), "Continue after refresh");

      yield* submit(threadId, "Hold the main chat");
      yield* Deferred.await(heldTurn);
      yield* send(child, "Branch result while the main chat waits");
      yield* submit(threadId, "Queue fresh context", false, true, "queue_after_active");
      yield* submit(threadId, "Queue a refresh", true, false, "queue_after_active");
      const queued = (yield* orchestrator.getThreadProjection(threadId)).messages.find(
        (message) => message.id === MessageId.make("Queue a refresh"),
      );
      assert.include(
        queued?.context?.sideChatRefresh ?? "",
        '"text":"Branch result while the main chat waits"',
      );
      yield* submit(threadId, "Queue a legacy refresh", true, false, "queue_after_active");
      const legacy = (yield* orchestrator.getThreadProjection(threadId)).messages.find(
        (message) => message.id === MessageId.make("Queue a legacy refresh"),
      );
      assert.isDefined(legacy);
      assert.isDefined(legacy.context);
      const { sideChatRefreshBefore: _captureTime, ...legacyContext } = legacy.context;
      const legacyUpdateAt = yield* DateTime.now;
      yield* eventSink.write({
        events: [
          {
            type: "message.updated",
            id: EventId.make("side-chat-legacy-queued-snapshot"),
            threadId,
            occurredAt: legacyUpdateAt,
            payload: { ...legacy, context: legacyContext },
          },
        ],
      });
      yield* Deferred.succeed(releaseHeldTurn, undefined);
      const settled = yield* waitForIdle(threadId);
      assert.equal(settled.runs.at(-1)?.status, "completed");
      assert.deepEqual(
        (yield* Ref.get(capturedTurns)).slice(-2).map((turn) => turn.text),
        ["Queue a refresh", "Queue a legacy refresh"],
      );

      yield* send(child, "Branch context before failed reset");
      yield* (yield* ProviderSessionManagerV2).closeInstance(CODEX_MODEL_SELECTION.instanceId);
      yield* Ref.set(failSessionOpen, true);
      assert.equal(yield* dispatch(threadId, "Fresh session fails to open", false, true), "failed");
      const failedReset = (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1);
      assert.equal(failedReset?.startedAt, null);
      yield* Ref.set(failSessionOpen, false);
      yield* send(child, "Branch context after failed reset");
      const afterFailure = yield* send(threadId, "Continue after failed reset");
      assert.include(afterFailure, '"text":"Branch context after failed reset"');
      assert.notInclude(afterFailure, '"text":"Branch context before failed reset"');
    }).pipe(
      Effect.provide(
        ProviderReplayHarness.layerWithRegistry(
          {
            name: "side-chat-auto-context",
            runtimePolicyOverride: {
              cwd,
              approvalPolicy: "never",
              sandboxPolicy: { type: "readOnly" },
            },
          },
          layerRegistry,
        ),
      ),
    );
  }),
);

it.live.each(["inline", "injected", "window", "attachments"] as const)(
  "keeps the assembled handoff prompt within the target's %s limit",
  (delivery) =>
    Effect.gen(function* () {
      const cwd = yield* checkpointWorkspace(`prompt-limit-${delivery}`);
      const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const injectedHistory = yield* Ref.make<ReadonlyArray<unknown>>([]);
      const child = ThreadId.make(`prompt-limit-child-${delivery}`);
      const maxPromptChars = 24_000;
      const answers = Object.fromEntries(
        [1, 2, 3, 4, 5, 6].map((run) => [run, `ANSWER-${run} ${"a".repeat(9_000)}`]),
      );
      const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
        makeTestAdapter({
          instanceId: CLAUDE_MODEL_SELECTION.instanceId,
          driver: CLAUDE_DRIVER,
          capabilities: ClaudeProviderCapabilitiesV2,
          modelSelection: CLAUDE_MODEL_SELECTION,
          responseByRunOrdinal: {},
          responseByThreadId: {
            [threadId]: answers,
            [child]: Object.fromEntries(
              [1, 2, 3, 4].map((run) => [run, `BRANCH-RESULT-${run} ${"b".repeat(900)}`]),
            ),
          },
          capturedTurns,
        }),
        makeTestAdapter({
          instanceId: CODEX_MODEL_SELECTION.instanceId,
          driver: CODEX_DRIVER,
          capabilities: CodexProviderCapabilitiesV2,
          modelSelection: CODEX_MODEL_SELECTION,
          responseByRunOrdinal: {},
          capturedTurns,
          ...(delivery === "window"
            ? { getModelContextWindow: () => 32_000 }
            : { getModelContextWindow: () => 1_000_000, maxPromptChars }),
          ...(delivery === "injected" ? { injectedHistory } : {}),
        }),
      ]);
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const send = Effect.fn("PromptLimitTest.send")(function* (
          target: ThreadId,
          prompt: string,
          modelSelection: ModelSelection,
          refreshSideChatContext = false,
          attachments: ReadonlyArray<ChatAttachment> = [],
        ) {
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make(`${target}:${prompt.slice(0, 40)}`),
            threadId: target,
            messageId: MessageId.make(`${target}:${prompt.slice(0, 40)}`),
            text: prompt,
            attachments,
            modelSelection,
            origin: { kind: "user" },
            createdBy: "user",
            creationSource: "web",
            dispatchMode: { type: "start_immediately" },
            refreshSideChatContext,
          });
          const settled = yield* waitForIdle(target);
          yield* worker.drain();
          assert.equal(settled.runs.at(-1)?.status, "completed");
        });
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make("prompt-limit-create"),
          threadId,
          projectId,
          title: "Prompt limit",
          modelSelection: CLAUDE_MODEL_SELECTION,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          createdBy: "user",
          creationSource: "web",
        });
        yield* orchestrator.dispatch({
          type: "thread.fork",
          commandId: CommandId.make("prompt-limit-fork"),
          sourceThreadId: threadId,
          targetThreadId: child,
          sourcePoint: { type: "latest_stable" },
          sideChat: true,
          createdBy: "user",
          creationSource: "web",
        });
        for (const run of [1, 2, 3, 4, 5, 6])
          yield* send(threadId, `Request ${run}`, CLAUDE_MODEL_SELECTION);
        // Eight related-chat excerpts of up to 800 characters ride with the switch.
        for (const run of [1, 2, 3, 4])
          yield* send(child, `Branch prompt ${run} ${"p".repeat(900)}`, CLAUDE_MODEL_SELECTION);
        // The adapter appends a line naming each attachment's saved path.
        const attachments = Array.from(
          { length: delivery === "attachments" ? 20 : 0 },
          (_, index) => ({
            type: "image" as const,
            id: `prompt-limit-image-${index}`,
            name: `${"n".repeat(240)}-${index}.png`,
            mimeType: "image/png",
            sizeBytes: 100_000,
          }),
        );
        yield* send(threadId, "Switch and continue", CODEX_MODEL_SELECTION, true, attachments);
        const turn = (yield* Ref.get(capturedTurns)).at(-1)!;
        assert.equal(turn.driver, CODEX_DRIVER);
        assert.include(turn.text, "BRANCH-RESULT");
        assert.match(
          turn.text,
          delivery === "attachments"
            ? /User message:\nSwitch and continue\n\n\[Attached image /
            : /User message:\nSwitch and continue$/,
        );
        // A 32k window keeps a 16k work reserve.
        if (delivery === "window") assert.isAtMost(estimateTextTokens(turn.text), 16_000);
        else assert.isAtMost(turn.text.length, maxPromptChars);
        if (delivery !== "injected") {
          assert.include(turn.text, "Context handoff");
          if (delivery !== "attachments") assert.include(turn.text, "ANSWER-6 ");
          assert.notInclude(turn.text, "omitted 0 items");
        } else {
          // Injection travels in its own request, so the prompt limit does not trim it.
          const injected = yield* encodeJson(yield* Ref.get(injectedHistory));
          for (const run of [1, 2, 3, 4, 5, 6]) assert.include(injected, `ANSWER-${run} `);
          assert.notInclude(turn.text, "ANSWER-");
        }
      }).pipe(
        Effect.provide(
          ProviderReplayHarness.layerWithRegistry(
            {
              name: `prompt-limit-${delivery}`,
              runtimePolicyOverride: {
                cwd,
                approvalPolicy: "never",
                sandboxPolicy: { type: "readOnly" },
              },
            },
            layerRegistry,
          ),
        ),
      );
    }),
);

interface RefusedAttempt {
  readonly approval: Exit.Exit<unknown, unknown>;
  readonly messages: ReadonlyArray<string>;
  readonly pending: unknown;
  readonly codexClosedSessions: ReadonlyArray<string>;
}

const isRevisedError = Schema.is(ProviderSwitchConsent.ProviderSwitchConsentRevisedError);

describe("context carry on a provider switch", () => {
  const carryThreadId = ThreadId.make("thread:context-carry");
  const answers = Object.fromEntries(
    [1, 2, 3, 4, 5, 6].map((run) => [run, `ANSWER-${run} ${"a".repeat(9_000)}`]),
  );
  // Six requests and answers of about 3k tokens each; a 32k window leaves about 16k for them.
  const runCarry = Effect.fn("ContextCarryTest.run")(function* (input: {
    readonly name: string;
    readonly codexWindow: number;
    readonly codexCompaction?: CodexCompactionOverride;
    readonly connectionCompactionLimit?: number;
    readonly sends: ReadonlyArray<OrchestrationV2ContextCarry | undefined>;
    readonly queueFirstSwitch?: boolean;
    /** The provider the sends after the first one pick; the new one by default. */
    readonly laterSendsTo?: ModelSelection;
    readonly textGenerationLayer?: Layer.Layer<TextGeneration.TextGeneration>;
    readonly serverSettings?: Parameters<typeof ServerSettings.layerTest>[0];
    readonly interruptWhileSummarizing?: {
      readonly started: Deferred.Deferred<void>;
      readonly release: Deferred.Deferred<void>;
    };
    /** Codex accepts injected history, so a switch tries the native route first. */
    readonly codexInjects?: boolean;
    /** Plan the first switch before sending it, recording what planning changed. */
    readonly planFirstSwitch?: boolean;
    /** Whether the planner knows Codex's window without a live provider. */
    readonly planKnowsWindow?: boolean;
    readonly previewWindow?: number;
    readonly creationSource?: "web" | "mobile";
    /** The provider each later send picks, overriding `laterSendsTo`. */
    readonly laterSendsToEach?: ReadonlyArray<ModelSelection>;
    /** Plan the last send instead of the first. */
    readonly planLastSwitch?: boolean;
    /** The first switch's text, such as a goal command that defers history. */
    readonly firstSwitchText?: string;
    /** Send the first switch through consent; `drift` lowers the window after approval. */
    readonly consent?:
      | "approve"
      | "drift"
      | "tamper"
      | "replay"
      | "changed_draft"
      | "changed_draft_and_history"
      | "revision_not_saved"
      | "changed_carry"
      | "changed_runtime_mode"
      | "busy"
      | "replay_behind_queue";
    /** Codex takes the first switch's history, then fails that turn before it starts. */
    readonly codexFailsFirstStart?: boolean;
    /** Codex declines injected history after the first switch. */
    readonly codexDeclinesLater?: boolean;
    /** The text of each later switch, overriding `Switch n`. */
    readonly laterSwitchTexts?: ReadonlyArray<string>;
    /**
     * The consented switch is a fork's second send: its first, on Claude, fails before the native
     * fork resolves, so the switch also carries the fork's history.
     */
    readonly consentOnFork?: boolean;
    /**
     * While the destination is prepared, another send claims the run the approval planned and is
     * then cancelled; the approval is tried again afterwards.
     */
    readonly racePreparedRun?: boolean;
    /** A newer draft is proposed while the approved destination is being prepared. */
    readonly reproposeWhilePreparing?: boolean;
    /** The consented switch's upload is gone by the time it is approved. */
    readonly consentUploadMissing?: boolean;
    /** Codex cannot open a session for the first switch, leaving its history undelivered. */
    readonly codexFailsFirstOpen?: boolean;
    /** Which switch goes through consent, counting from 1; the first by default. */
    readonly consentOnSwitch?: number;
    /** Attach a pending upload to the consented switch. */
    readonly consentUpload?: boolean;
    /** Codex's first injection fails without saying whether it landed. */
    readonly failFirstInjection?: boolean;
    /** Codex refuses injected history outright. */
    readonly codexDeclinesInjection?: boolean;
    /** Codex can prepare a detached destination before the send is recorded. */
    readonly codexPrepares?: boolean;
  }) {
    const cwd = yield* checkpointWorkspace(`context-carry-${input.name}`);
    const injectedHistory = yield* Ref.make<ReadonlyArray<unknown>>([]);
    const layerDatabase = SqlitePersistence.layerMemory;
    const preparedThreads = yield* Ref.make<ReadonlyArray<string>>([]);
    const codexOpenFails = yield* Ref.make(input.codexFailsFirstOpen === true);
    const codexClosedSessions = yield* Ref.make<ReadonlyArray<string>>([]);
    const whilePreparing = yield* Ref.make<Effect.Effect<void>>(Effect.void);
    const codexDeclining = yield* Ref.make(false);
    const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
    const backgroundWork = yield* Ref.make(true);
    const closedSessions = yield* Ref.make<ReadonlyArray<string>>([]);
    const lastClaudeStarted = yield* Deferred.make<void>();
    const releaseLastClaude = yield* Deferred.make<void>();
    const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
      makeTestAdapter({
        instanceId: CLAUDE_MODEL_SELECTION.instanceId,
        driver: CLAUDE_DRIVER,
        capabilities: ClaudeProviderCapabilitiesV2,
        modelSelection: CLAUDE_MODEL_SELECTION,
        responseByRunOrdinal: answers,
        capturedTurns,
        backgroundWork,
        closedSessions,
        ...(input.queueFirstSwitch === true
          ? {
              holdRunOrdinal: 6,
              holdFirstTurn: lastClaudeStarted,
              releaseFirstTurn: releaseLastClaude,
            }
          : {}),
      }),
      makeTestAdapter({
        instanceId: CODEX_MODEL_SELECTION.instanceId,
        driver: CODEX_DRIVER,
        capabilities: CodexProviderCapabilitiesV2,
        modelSelection: CODEX_MODEL_SELECTION,
        responseByRunOrdinal: {},
        capturedTurns,
        ...(input.codexInjects === true ? { injectedHistory } : {}),
        ...(input.failFirstInjection === true ? { failInjectionOnce: yield* Ref.make(true) } : {}),
        ...(input.codexDeclinesInjection === true ? { declineInjection: true } : {}),
        ...(input.codexPrepares === true ? { preparedThreads } : {}),
        failSessionOpen: codexOpenFails,
        closedSessions: codexClosedSessions,
        whilePreparing,
        ...(input.codexDeclinesLater === true ? { declineInjectionWhile: codexDeclining } : {}),
        ...(input.codexFailsFirstStart === true ? { failStartOnce: yield* Ref.make(true) } : {}),
        ...(input.planKnowsWindow === false
          ? {}
          : {
              cachedModelContextWindow: {
                tokens: input.previewWindow ?? input.codexWindow,
                provisional: input.previewWindow !== undefined,
              },
            }),
        readModelContextWindow: (selection, _cwd, threadCompaction) =>
          Effect.succeed(
            input.connectionCompactionLimit === undefined
              ? input.codexWindow
              : codexHandoffWindow(
                  undefined,
                  selection.model,
                  {
                    model_context_window: input.codexWindow,
                    model_auto_compact_token_limit: input.connectionCompactionLimit,
                    model_auto_compact_token_limit_scope: "total",
                  },
                  threadCompaction,
                ),
          ),
      }),
    ]);
    return yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const sendCommand = (
        prompt: string,
        modelSelection: ModelSelection,
        contextCarry?: OrchestrationV2ContextCarry,
        queue = false,
      ) =>
        ({
          type: "message.dispatch",
          commandId: CommandId.make(`context-carry:${prompt}`),
          threadId: carryThreadId,
          messageId: MessageId.make(`context-carry:${prompt}`),
          text: prompt,
          attachments: [],
          modelSelection,
          origin: { kind: "user" },
          createdBy: "user",
          creationSource: input.creationSource ?? "web",
          dispatchMode: { type: queue ? "queue_after_active" : "start_immediately" },
          ...(contextCarry === undefined ? {} : { contextCarry }),
        }) satisfies Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>;
      const dispatch = (...args: Parameters<typeof sendCommand>) =>
        orchestrator.dispatch(sendCommand(...args));
      const settle = Effect.gen(function* () {
        yield* waitForIdle(carryThreadId);
        yield* worker.drain();
      });
      const sql = yield* SqlClient.SqlClient;
      // Every table's rows, so planning is shown to change no stored state at all.
      const storedState = Effect.gen(function* () {
        const tables = yield* sql<{ readonly name: string }>`
          SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name
        `;
        const rows: Record<string, string> = {};
        for (const { name } of tables)
          rows[name] = JSON.stringify(
            yield* sql.unsafe(
              // The worker settles the previous turn's effects in the background; planning adds none.
              name === "orchestration_v2_effect_outbox"
                ? `SELECT effect_id, payload_json FROM "${name}" ORDER BY effect_id`
                : `SELECT * FROM "${name}"`,
            ),
          );
        return rows;
      });
      const providerCalls = Effect.all([Ref.get(capturedTurns), Ref.get(injectedHistory)]);
      const planSwitch = Effect.fn("ContextCarryTest.planSwitch")(function* (
        command: ReturnType<typeof sendCommand>,
      ) {
        const stateBefore = yield* storedState;
        const callsBefore = yield* providerCalls;
        const spans: Array<Tracer.NativeSpan> = [];
        const tracer = Tracer.make({
          span(options) {
            const span = new Tracer.NativeSpan(options);
            spans.push(span);
            return span;
          },
        });
        const turnStart = yield* ProviderTurnStart.ProviderTurnStartServiceV2;
        const codexAdapter = yield* (yield* ProviderAdapterRegistry.ProviderAdapterRegistryV2).get(
          CODEX_MODEL_SELECTION.instanceId,
        );
        const planned = yield* Effect.gen(function* () {
          const staying = yield* orchestrator.planProviderSwitch({
            ...command,
            modelSelection: CLAUDE_MODEL_SELECTION,
          });
          const planning = yield* orchestrator.planProviderSwitch(command);
          assert.isNotNull(planning);
          // No session: only what is known before the destination starts.
          const plan = (planId: string) =>
            turnStart.planSwitch({
              threadId: carryThreadId,
              planId,
              runId: planning!.runId,
              planned: planning!.events,
              target: codexAdapter,
            });
          const first = yield* plan("plan-a");
          const again = yield* plan("plan-a");
          return { staying, first, again, otherPlan: yield* plan("plan-b") };
        }).pipe(Effect.provideService(Tracer.Tracer, tracer));
        return {
          plan: planned.first,
          repeatable: JSON.stringify(planned.first) === JSON.stringify(planned.again),
          staying: planned.staying,
          otherPlan: planned.otherPlan,
          statements: spans.flatMap((span) => {
            const text = span.attributes.get("db.query.text");
            return typeof text === "string" ? [text.trim()] : [];
          }),
          changedTables: Object.entries(yield* storedState).flatMap(([name, rows]) =>
            rows === stateBefore[name] ? [] : [name],
          ),
          calledProvider: JSON.stringify(yield* providerCalls) !== JSON.stringify(callsBefore),
        };
      });
      let planned: Effect.Success<ReturnType<typeof planSwitch>> | undefined;
      const eventSink = yield* EventSink.EventSinkV2;
      let consent:
        | {
            readonly proposed: Effect.Success<
              ReturnType<typeof ProviderSwitchConsent.proposeProviderSwitch>
            >;
            readonly approval: Exit.Exit<unknown, unknown>;
            readonly wroteEvents: boolean;
            readonly pending: Effect.Success<ReturnType<typeof readPendingProviderSwitch>>;
            readonly storedProposal: unknown;
            readonly pendingUploads: number;
            readonly claimedUploads: number;
            readonly lastTurnStart: string;
            readonly refusedFirst?: RefusedAttempt;
          }
        | undefined;
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("context-carry-create"),
        threadId: carryThreadId,
        projectId,
        title: "Context carry",
        modelSelection: CLAUDE_MODEL_SELECTION,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      if (input.codexCompaction !== undefined) {
        yield* orchestrator.dispatch({
          type: "thread.metadata.update",
          commandId: CommandId.make("context-carry-compaction"),
          threadId: carryThreadId,
          compactionOverride: {
            instanceId: CODEX_MODEL_SELECTION.instanceId,
            value: { driver: "codex", ...input.codexCompaction },
          },
        });
      }
      for (const run of [1, 2, 3, 4, 5]) {
        yield* dispatch(`Request ${run}`, CLAUDE_MODEL_SELECTION);
        yield* settle;
      }
      yield* dispatch("Request 6", CLAUDE_MODEL_SELECTION);
      // The thread whose switch goes through consent: this one, or a fork of it.
      let switchThreadId = carryThreadId;
      /** Sends one switch through consent, recording what the approval did. */
      const approveSwitch = Effect.fn("ContextCarryTest.approveSwitch")(function* (
        text: string,
        to: ModelSelection,
        carry: OrchestrationV2ContextCarry | undefined,
      ) {
        const serverConfig = yield* ProviderReplayHarness.makeReplayServerConfig(
          `context-carry-${input.name}-consent`,
        ).pipe(Effect.provide(NodeServices.layer), Effect.orDie);
        const fs = yield* Effect.service(FileSystem.FileSystem).pipe(
          Effect.provide(NodeServices.layer),
        );
        const upload: ReadonlyArray<ChatAttachment> =
          input.consentUpload === true
            ? yield* Effect.gen(function* () {
                const id = createPendingAttachmentId()!;
                yield* fs.makeDirectory(serverConfig.attachmentsDir, { recursive: true });
                yield* fs.writeFile(
                  `${serverConfig.attachmentsDir}/${id}.png`,
                  new Uint8Array([1, 2, 3]),
                );
                return [
                  {
                    type: "image" as const,
                    id: ChatAttachmentId.make(id),
                    name: "upload.png",
                    mimeType: "image/png",
                    sizeBytes: 3,
                  },
                ];
              })
            : [];
        const command = {
          ...sendCommand(text, to, carry),
          threadId: switchThreadId,
          attachments: upload,
        };
        const proposed = yield* ProviderSwitchConsent.proposeProviderSwitch({
          command,
          planId: "consent-a",
        }).pipe(Effect.provideService(ServerConfig.ServerConfig, serverConfig));
        if (input.racePreparedRun === true) {
          const services = yield* Effect.context<Orchestrator.OrchestratorV2>();
          yield* Ref.set(
            whilePreparing,
            Effect.gen(function* () {
              yield* Ref.set(whilePreparing, Effect.void);
              yield* orchestrator.dispatch({
                ...sendCommand("Started elsewhere", to),
                commandId: CommandId.make("context-carry-race-deferred"),
                messageId: MessageId.make("context-carry-race-deferred"),
                threadId: switchThreadId,
                dispatchMode: { type: "defer_start" },
              });
              yield* orchestrator.dispatch({
                type: "thread.archive",
                commandId: CommandId.make("context-carry-race-archive"),
                threadId: switchThreadId,
              });
              yield* orchestrator.dispatch({
                type: "thread.unarchive",
                commandId: CommandId.make("context-carry-race-unarchive"),
                threadId: switchThreadId,
              });
            }).pipe(Effect.provideContext(services), Effect.orDie),
          );
        }
        if (input.reproposeWhilePreparing === true) {
          const services =
            yield* Effect.context<
              Exclude<
                Effect.Services<ReturnType<typeof ProviderSwitchConsent.proposeProviderSwitch>>,
                ServerConfig.ServerConfig
              >
            >();
          yield* Ref.set(
            whilePreparing,
            ProviderSwitchConsent.proposeProviderSwitch({
              command: { ...command, text: `${text}, newer` },
              planId: "consent-newer",
            }).pipe(
              Effect.provideService(ServerConfig.ServerConfig, serverConfig),
              Effect.provideContext(services),
              Effect.orDie,
              Effect.asVoid,
            ),
          );
        }
        if (input.consentUploadMissing === true) {
          // The pending upload expires after the user approved the send.
          for (const attachment of upload) {
            yield* fs.remove(`${serverConfig.attachmentsDir}/${attachment.id}.png`);
          }
        }
        const changesDraft =
          input.consent === "changed_draft" || input.consent === "changed_draft_and_history";
        const { contextCarry: _carry, ...withoutCarry } = command;
        const sent =
          input.consent === "changed_carry"
            ? withoutCarry
            : input.consent === "changed_runtime_mode"
              ? { ...command, runtimeMode: "approval-required" as const }
              : changesDraft
                ? { ...command, text: `${text}, edited` }
                : command;
        if (input.consent === "busy") {
          // Another send starts first, so the approved one would only queue.
          yield* dispatch("Busy request", CLAUDE_MODEL_SELECTION);
        }
        if (
          input.consent === "drift" ||
          input.consent === "changed_draft_and_history" ||
          input.consent === "revision_not_saved"
        ) {
          yield* orchestrator.dispatch({
            type: "thread.metadata.update",
            commandId: CommandId.make("context-carry-consent-drift"),
            threadId: carryThreadId,
            compactionOverride: {
              instanceId: CODEX_MODEL_SELECTION.instanceId,
              value: { driver: "codex", limit: 20_000, scope: "total" },
            },
          });
        }
        const sequenceBefore = yield* eventSink.latestSequence();
        const services = Effect.provideService(ServerConfig.ServerConfig, serverConfig);
        // Stands in for history that changed after the commit, as a restart could find it.
        const tampered = orchestrator.dispatchApprovedProviderSwitch(command, {
          planId: "consent-a",
          verify: () =>
            Effect.gen(function* () {
              const saved = (yield* readPendingProviderSwitch(switchThreadId))!;
              return {
                binding: {
                  planId: "consent-a",
                  carriedItemIds: saved.proposal.carriedItemIds,
                  sourceDigest: saved.historyRevision,
                  payloadDigest: "tampered",
                },
              };
            }).pipe(Effect.provideService(SqlClient.SqlClient, sql), services, Effect.orDie),
        });
        const approved = ProviderSwitchConsent.dispatchApprovedProviderSwitch({
          command: sent,
          planId: "consent-a",
          revisedPlanId: input.consent === "revision_not_saved" ? "consent-a" : "consent-b",
        });
        const provideApproval = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
          effect.pipe(
            Effect.provideService(ServerConfig.ServerConfig, serverConfig),
            Effect.provide(
              Layer.mergeAll(
                DocumentText.layer.pipe(Layer.provide(NodeServices.layer)),
                NodeServices.layer,
                Layer.mock(ThreadWorkspace)({}),
              ),
            ),
          );
        let approval: Exit.Exit<unknown, unknown> = yield* Effect.exit(
          (input.consent === "tamper"
            ? tampered
            : input.consent === "replay"
              ? Effect.andThen(approved, approved)
              : input.consent === "replay_behind_queue"
                ? approved.pipe(
                    Effect.andThen(
                      dispatch("Queued request", CODEX_MODEL_SELECTION, undefined, true),
                    ),
                    Effect.andThen(approved),
                  )
                : approved
          ).pipe(
            Effect.provideService(ServerConfig.ServerConfig, serverConfig),
            Effect.provide(
              Layer.mergeAll(
                DocumentText.layer.pipe(Layer.provide(NodeServices.layer)),
                NodeServices.layer,
                Layer.mock(ThreadWorkspace)({}),
              ),
            ),
          ),
        );
        // A refused attempt leaves the approval to try again once the race is over.
        let refusedFirst: RefusedAttempt | undefined;
        if (input.racePreparedRun === true) {
          yield* settle;
          refusedFirst = {
            approval,
            messages: (yield* orchestrator.getThreadProjection(switchThreadId)).messages.map(
              (message) => message.text,
            ),
            pending: yield* readPendingProviderSwitch(switchThreadId),
            codexClosedSessions: yield* Ref.get(codexClosedSessions),
          };
          approval = yield* Effect.exit(provideApproval(approved));
        }
        yield* settle;
        const stored = yield* fs
          .readDirectory(serverConfig.attachmentsDir)
          .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
        const [outbox] = yield* sql<{ readonly payload_json: string }>`
          SELECT payload_json FROM orchestration_v2_effect_outbox
          WHERE effect_type = 'provider-turn.start' ORDER BY created_at DESC LIMIT 1
        `;
        const [storedRow] = yield* sql<{ readonly proposal_json: string }>`
          SELECT proposal_json FROM pending_provider_switches WHERE thread_id = ${switchThreadId}
        `;
        consent = {
          proposed,
          approval,
          wroteEvents: (yield* eventSink.latestSequence()) !== sequenceBefore,
          pending: yield* readPendingProviderSwitch(switchThreadId),
          storedProposal: storedRow === undefined ? undefined : JSON.parse(storedRow.proposal_json),
          pendingUploads: stored.filter((name) => name.startsWith("pending-")).length,
          claimedUploads: stored.filter((name) => !name.startsWith("pending-")).length,
          lastTurnStart: outbox?.payload_json ?? "",
          ...(refusedFirst === undefined ? {} : { refusedFirst }),
        };
      });
      const forkThreadId = ThreadId.make("thread:context-carry-fork");
      if (input.consentOnFork === true) {
        yield* settle;
        yield* orchestrator.dispatch({
          type: "thread.fork",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("context-carry-fork"),
          sourceThreadId: carryThreadId,
          targetThreadId: forkThreadId,
          sourcePoint: {
            type: "run",
            runId: (yield* orchestrator.getThreadProjection(carryThreadId)).runs.at(-1)!.id,
          },
          title: "Fork",
        });
        // The first send is stopped while it starts, before the native fork resolves.
        yield* orchestrator.dispatch({
          ...sendCommand("Fork request", CLAUDE_MODEL_SELECTION),
          commandId: CommandId.make("context-carry-fork-request"),
          messageId: MessageId.make("context-carry-fork-request"),
          threadId: forkThreadId,
        });
        yield* orchestrator.dispatch({
          type: "run.interrupt",
          commandId: CommandId.make("context-carry-fork-interrupt"),
          threadId: forkThreadId,
          runId: (yield* orchestrator.getThreadProjection(forkThreadId)).runs[0]!.id,
        });
        yield* waitForIdle(forkThreadId);
        yield* worker.drain();
        switchThreadId = forkThreadId;
      }
      const [firstSwitch, ...laterSwitches] = input.sends;
      if (input.queueFirstSwitch === true) {
        yield* Deferred.await(lastClaudeStarted);
        yield* dispatch("Switch 1", CODEX_MODEL_SELECTION, firstSwitch, true);
        assert.deepEqual(
          (yield* orchestrator.getThreadProjection(carryThreadId)).runs.at(-1)?.contextCarry,
          firstSwitch,
        );
        yield* Deferred.succeed(releaseLastClaude, undefined);
      } else {
        yield* settle;
        if (input.planFirstSwitch === true) {
          planned = yield* planSwitch(sendCommand("Switch 1", CODEX_MODEL_SELECTION, firstSwitch));
        }
        if (input.consent === undefined || (input.consentOnSwitch ?? 1) !== 1) {
          yield* dispatch(input.firstSwitchText ?? "Switch 1", CODEX_MODEL_SELECTION, firstSwitch);
        } else {
          yield* approveSwitch(
            input.firstSwitchText ?? "Switch 1",
            CODEX_MODEL_SELECTION,
            firstSwitch,
          );
        }
      }
      if (input.interruptWhileSummarizing !== undefined) {
        yield* Deferred.await(input.interruptWhileSummarizing.started);
        const duringSummary = yield* orchestrator.getThreadProjection(carryThreadId);
        const switchRun = latestRunOf(duringSummary);
        const runningHandoff = duringSummary.turnItems.find(
          (item) => item.type === "handoff" && item.runId === switchRun.id,
        );
        assert.equal(runningHandoff?.status, "running");
        yield* orchestrator.dispatch({
          type: "run.interrupt",
          commandId: CommandId.make("context-carry:interrupt-summary"),
          threadId: carryThreadId,
          runId: switchRun.id,
        });
        yield* Deferred.succeed(input.interruptWhileSummarizing.release, undefined);
      }
      yield* settle;
      yield* Ref.set(codexOpenFails, false);
      if (input.codexDeclinesLater === true) yield* Ref.set(codexDeclining, true);
      for (const [index, carry] of laterSwitches.entries()) {
        const to = input.laterSendsToEach?.[index] ?? input.laterSendsTo ?? CODEX_MODEL_SELECTION;
        if (input.planLastSwitch === true && index === laterSwitches.length - 1) {
          planned = yield* planSwitch(sendCommand(`Switch ${index + 2}`, to, carry));
        }
        const text = input.laterSwitchTexts?.[index] ?? `Switch ${index + 2}`;
        if (input.consent !== undefined && input.consentOnSwitch === index + 2) {
          yield* approveSwitch(text, to, carry);
        } else {
          yield* dispatch(text, to, carry);
        }
        yield* settle;
      }
      return {
        cwd,
        planned,
        consent,
        injected: yield* Ref.get(injectedHistory),
        prepared: yield* Ref.get(preparedThreads),
        forkProjection:
          input.consentOnFork === true
            ? yield* waitForIdle(forkThreadId).pipe(
                Effect.andThen(worker.drain()),
                Effect.andThen(orchestrator.getThreadProjection(forkThreadId)),
              )
            : undefined,
        codexClosedSessions: yield* Ref.get(codexClosedSessions),
        projection: yield* orchestrator.getThreadProjection(carryThreadId),
        codexTurns: (yield* Ref.get(capturedTurns)).filter((turn) => turn.driver === CODEX_DRIVER),
        claudeTurnsAfterFirst: (yield* Ref.get(capturedTurns))
          .filter((turn) => turn.driver === CLAUDE_DRIVER)
          .slice(6),
      };
    }).pipe(
      Effect.provide(
        Layer.merge(
          ProviderReplayHarness.layerWithRegistry(
            {
              name: `context-carry-${input.name}`,
              runtimePolicyOverride: {
                cwd,
                approvalPolicy: "never",
                sandboxPolicy: { type: "readOnly" },
              },
            },
            layerRegistry,
            {
              ...(input.textGenerationLayer === undefined
                ? {}
                : { textGenerationLayer: input.textGenerationLayer }),
              ...(input.serverSettings === undefined
                ? {}
                : { serverSettings: input.serverSettings }),
              databaseLayer: layerDatabase,
            },
          ),
          // The harness and the planning checks read the same database.
          Layer.merge(layerDatabase, CommandReceiptStore.layer.pipe(Layer.provide(layerDatabase))),
        ),
      ),
    );
  });
  /** The switch record and the handoff row of the run that last tried to deliver it. */
  const handoffOf = (
    projection: OrchestrationV2ThreadProjection,
    run = latestRunOf(projection),
  ) => {
    const [record] = projection.contextHandoffs.filter(
      (handoff) => handoff.history?.carry !== undefined,
    );
    assert.isDefined(record);
    const item = projection.turnItems.find(
      (candidate) =>
        candidate.type === "handoff" &&
        candidate.contextHandoffId === record!.id &&
        candidate.runId === run.id,
    );
    assert.equal(item?.type, "handoff");
    return {
      record: record!,
      carry: item?.type === "handoff" ? item.carry : undefined,
      status: item?.status,
    };
  };
  const latestRunOf = (projection: OrchestrationV2ThreadProjection) =>
    projection.runs.filter((run) => run.status !== "queued").at(-1)!;
  // Each run contributes its request and then its answer, oldest first.
  const historyMarkers = [1, 2, 3, 4, 5, 6].flatMap((run) => [
    quotedText(`Request ${run}`),
    `ANSWER-${run} `,
  ]);
  const assertCountsMatchDelivery = (projection: OrchestrationV2ThreadProjection) => {
    const { record, carry } = handoffOf(projection);
    assert.equal(
      carry?.coveredItems,
      record.history?.sources?.reduce((count, source) => count + source.itemIds.length, 0),
    );
    assert.equal(carry?.omittedItems, record.delivery?.omittedItemIds?.length);
    assert.equal(carry?.omittedToolItems, 0);
    assert.isAbove(carry?.estimatedTokens ?? 0, 0);
    assert.isUndefined(carry?.fellBack);
    const wireItem = projectThreadProjectionForWire(projection).turnItems.find(
      (item) =>
        item.type === "handoff" &&
        item.contextHandoffId === record.id &&
        item.runId === latestRunOf(projection).id,
    );
    assert.deepEqual(wireItem?.type === "handoff" ? wireItem.carry : undefined, carry);
    return carry!;
  };

  it.live.each([
    { label: "sent directly", queued: false },
    { label: "queued behind a run", queued: true },
  ])(
    "carries messages first when whole does not fit, $label, and says so on the switch's row",
    ({ queued }) =>
      Effect.gen(function* () {
        const result = yield* runCarry({
          name: `whole-falls-back${queued ? "-queued" : ""}`,
          codexWindow: 32_000,
          sends: [{ mode: "whole" }],
          queueFirstSwitch: queued,
        });
        const switched = latestRunOf(result.projection);
        assert.equal(switched.status, "completed");
        assert.equal(switched.providerInstanceId, CODEX_MODEL_SELECTION.instanceId);
        assert.lengthOf(result.codexTurns, 1);
        const text = result.codexTurns[0]!.text;
        for (const kept of ["Context handoff", quotedText("Request 1"), "ANSWER-6 ", "Switch 1"])
          assert.include(text, kept);
        const { record, carry } = handoffOf(result.projection);
        assert.deepInclude(carry, { mode: "whole", fellBack: true });
        assert.isAbove(carry?.omittedItems ?? 0, 0);
        assert.equal(carry?.omittedItems, record.delivery?.omittedItemIds?.length);
        assert.isFalse(
          result.projection.turnItems.some(
            (item) => item.runId === switched.id && item.type === "error",
          ),
        );
      }),
  );

  it.live.each([
    { label: "inline", codexInjects: false },
    { label: "native", codexInjects: true },
  ])(
    "plans a switch that omits history exactly as delivery then carries it, without writing: $label",
    ({ codexInjects }) =>
      Effect.gen(function* () {
        const result = yield* runCarry({
          name: `plan-matches-delivery-${codexInjects ? "native" : "inline"}`,
          codexWindow: 32_000,
          sends: [{ mode: "whole" }],
          codexInjects,
          planFirstSwitch: true,
        });
        const planned = result.planned!;
        assert.deepEqual(planned.changedTables, []);
        assert.isAbove(planned.statements.length, 0);
        assert.deepEqual(
          planned.statements.filter((statement) =>
            /^(INSERT|UPDATE|DELETE|REPLACE|CREATE|DROP|ALTER)\b/i.test(statement),
          ),
          [],
        );
        assert.isFalse(planned.calledProvider);
        assert.isNull(planned.staying);
        assert.isTrue(planned.repeatable);
        assert.deepEqual(
          planned.plan.routes.map(({ route, outcome }) => ({ route, outcome })),
          codexInjects
            ? [
                { route: "native", outcome: "ready" },
                { route: "inline", outcome: "ready" },
              ]
            : [{ route: "inline", outcome: "ready" }],
        );
        const [first] = planned.plan.routes;
        const [otherFirst] = planned.otherPlan.routes;
        assert.isTrue(first?.outcome === "ready" && otherFirst?.outcome === "ready");
        if (first?.outcome !== "ready" || otherFirst?.outcome !== "ready") return;
        // The digest binds the plan identity as well as the payload.
        assert.notEqual(first.payloadDigest, otherFirst.payloadDigest);
        assert.deepEqual(first.proposal.carriedItemIds, otherFirst.proposal.carriedItemIds);

        const { record, carry } = handoffOf(result.projection);
        assert.deepEqual(
          [...first.proposal.carriedItemIds].sort(),
          [...deliveredItemIds(record)].sort(),
        );
        // The review sample names only items delivery then carried or omitted, all retrievable.
        const deliveredIds = new Set<string>(deliveredItemIds(record));
        const omittedIds = new Set<string>(record.delivery?.omittedItemIds ?? []);
        assert.isAtMost(first.sources.length, 12);
        assert.sameMembers(
          [...new Set(first.sources.map((source) => source.disposition))],
          ["carried", "omitted"],
        );
        for (const source of first.sources) {
          assert.equal(source.threadId, carryThreadId);
          assert.isTrue(
            source.disposition === "carried"
              ? deliveredIds.has(source.itemId)
              : omittedIds.has(source.itemId) && !deliveredIds.has(source.itemId),
          );
          const item = result.projection.turnItems.find(
            (candidate) => candidate.id === source.itemId,
          );
          assert.equal(item?.type, source.kind);
        }
        assert.include(
          first.sources.map((source) => source.kind),
          "user_message",
        );
        assert.deepEqual(first.sources, otherFirst.sources);
        const { coverage } = first.proposal;
        assert.isAbove(coverage.omittedMessages, 0);
        assert.equal(
          coverage.omittedMessages + coverage.omittedToolItems + coverage.unavailableItems,
          carry?.omittedItems,
        );
        const { mode, coveredItems, omittedItems, omittedToolItems, fellBack } =
          first.proposal.carry;
        assert.deepEqual(
          { mode, coveredItems, omittedItems, omittedToolItems, fellBack },
          {
            mode: carry?.mode,
            coveredItems: carry?.coveredItems,
            omittedItems: carry?.omittedItems,
            omittedToolItems: carry?.omittedToolItems,
            fellBack: carry?.fellBack,
          },
        );
        assert.deepEqual(planned.plan.provisional, ["tool_access"]);
        const { sizing } = planned.plan;
        assert.deepInclude(sizing, {
          windowTokens: 32_000,
          windowSource: "model",
          reserveTokens: 16_000,
        });
        assert.isAtMost(first.proposal.historyBudgetTokens, sizing.budgetTokens);
        assert.lengthOf(result.codexTurns, 1);
        const sent = result.codexTurns[0]!.text;
        // What the destination received, as the route sends it.
        const delivered: ContextHandoffRenderedPayload = codexInjects
          ? { route: "native", items: result.injected as ReturnType<typeof historyResponseItems> }
          : { route: "inline", context: sent.slice(0, sent.lastIndexOf("\n\nUser message:\n")) };
        if (codexInjects) assert.notInclude(sent, "ANSWER-6 ");
        const deliveredDigest = yield* fingerprintHandoffPayload(
          { planId: "plan-a", threadId: carryThreadId, target: CODEX_MODEL_SELECTION },
          deliveredItemIds(record),
          delivered,
        ).pipe(Effect.provide(Digest.layerWebCrypto));
        assert.equal(first.payloadDigest, deliveredDigest);
      }),
  );

  it.live(
    "marks a plan provisional when the destination's window is unknown before it starts",
    () =>
      Effect.gen(function* () {
        const result = yield* runCarry({
          name: "plan-unknown-window",
          codexWindow: 32_000,
          sends: [{ mode: "whole" }],
          planFirstSwitch: true,
          planKnowsWindow: false,
        });
        const { plan } = result.planned!;
        assert.include(plan.provisional, "model_window");
        assert.deepInclude(plan.sizing, { windowTokens: 128_000, windowSource: "default" });
        const [first] = plan.routes;
        assert.equal(first?.outcome, "ready");
        // The conservative estimate carries more than the real window allowed.
        const { record } = handoffOf(result.projection);
        if (first?.outcome === "ready") {
          assert.isAbove(first.proposal.carriedItemIds.length, deliveredItemIds(record).length);
        }
      }),
  );

  it.live.each([
    { label: "resumed", failFirstInjection: false },
    { label: "with an unconfirmed delivery", failFirstInjection: true },
  ])(
    "plans a return to a native conversation $label without assuming the resume",
    ({ failFirstInjection }) =>
      Effect.gen(function* () {
        const result = yield* runCarry({
          name: `plan-return-${failFirstInjection ? "uncertain" : "resumed"}`,
          codexWindow: 32_000,
          sends: [{ mode: "whole" }, undefined, { mode: "whole" }],
          laterSendsToEach: [CLAUDE_MODEL_SELECTION, CODEX_MODEL_SELECTION],
          codexInjects: true,
          failFirstInjection,
          planLastSwitch: true,
        });
        const { plan } = result.planned!;
        assert.include(plan.provisional, "native_resume");
        if (failFirstInjection) {
          assert.deepEqual(
            plan.routes.map(({ outcome }) => outcome),
            ["uncertain_delivery", "uncertain_delivery"],
          );
        } else {
          assert.isTrue(plan.routes.every(({ outcome }) => outcome !== "uncertain_delivery"));
        }
      }),
  );

  it.live("plans the turn that delivers a switch a goal command deferred", () =>
    Effect.gen(function* () {
      const result = yield* runCarry({
        name: "plan-deferred-goal",
        codexWindow: 32_000,
        sends: [{ mode: "whole" }, undefined],
        firstSwitchText: "/goal finish the request",
        planLastSwitch: true,
      });
      const [first] = result.planned!.plan.routes;
      assert.equal(first?.outcome, "ready");
      const { record } = handoffOf(result.projection);
      if (first?.outcome === "ready") {
        assert.deepEqual(
          [...first.proposal.carriedItemIds].sort(),
          [...deliveredItemIds(record)].sort(),
        );
      }
    }),
  );

  it.live(
    "sends an approved switch with exactly the approved payload and consumes its reservation",
    () =>
      Effect.gen(function* () {
        const result = yield* runCarry({
          name: "consent-approved",
          codexWindow: 32_000,
          sends: [{ mode: "whole" }],
          consent: "approve",
          consentUpload: true,
        });
        const consent = result.consent!;
        assert.equal(consent.proposed.type, "awaiting_consent");
        assert.isTrue(Exit.isSuccess(consent.approval));
        assert.isNull(consent.pending);
        // The run keeps the approval by reference only, and clients never receive it.
        const switchRun = latestRunOf(result.projection);
        assert.equal(switchRun.approvedSwitch?.planId, "consent-a");
        assert.notInclude(JSON.stringify(switchRun.approvedSwitch), "ANSWER-");
        assert.isUndefined(
          projectThreadProjectionForWire(result.projection).runs.at(-1)?.approvedSwitch,
        );
        assert.notInclude(consent.lastTurnStart, "approvedSwitch");
        assert.deepEqual(
          { pending: consent.pendingUploads, claimed: consent.claimedUploads },
          { pending: 1, claimed: 1 },
        );
        const plan =
          consent.proposed.type === "awaiting_consent" ? consent.proposed.plan : undefined;
        const [first] = plan?.routes ?? [];
        assert.equal(first?.outcome, "ready");
        const { record } = handoffOf(result.projection);
        const sent = result.codexTurns[0]!.text;
        const deliveredDigest = yield* fingerprintHandoffPayload(
          { planId: "consent-a", threadId: carryThreadId, target: CODEX_MODEL_SELECTION },
          deliveredItemIds(record),
          { route: "inline", context: sent.slice(0, sent.lastIndexOf("\n\nUser message:\n")) },
        ).pipe(Effect.provide(Digest.layerWebCrypto));
        assert.equal(first?.outcome === "ready" ? first.payloadDigest : undefined, deliveredDigest);
      }),
  );

  it.live("saves a revised plan instead of sending when the approved coverage drifted", () =>
    Effect.gen(function* () {
      const result = yield* runCarry({
        name: "consent-drift",
        codexWindow: 32_000,
        sends: [{ mode: "whole" }],
        consent: "drift",
        consentUpload: true,
      });
      const consent = result.consent!;
      assert.equal(consent.proposed.type, "awaiting_consent");
      assert.isTrue(Exit.isFailure(consent.approval));
      assert.include(JSON.stringify(consent.approval), "ProviderSwitchConsentRevisedError");
      assert.isFalse(consent.wroteEvents);
      assert.deepInclude(consent.pending, { planId: "consent-b", status: "awaiting_consent" });
      const revised = Exit.isFailure(consent.approval)
        ? Cause.squash(consent.approval.cause)
        : undefined;
      assert.isTrue(isRevisedError(revised));
      if (!isRevisedError(revised)) return;
      // Sizing and the sample describe the revised plan, not the one first approved.
      const proposedPlan =
        consent.proposed.type === "awaiting_consent" ? consent.proposed.plan : undefined;
      assert.isBelow(revised.sizing.budgetTokens, proposedPlan!.sizing.budgetTokens);
      assert.deepEqual(revised.provisional, proposedPlan!.provisional);
      const revisedCarried = new Set<string>(consent.pending!.proposal.carriedItemIds);
      assert.isNotEmpty(revised.sources);
      for (const source of revised.sources) {
        assert.equal(source.disposition === "carried", revisedCarried.has(source.itemId));
      }
      // The saved revision keeps the approval, never the review sample.
      assert.deepEqual(Object.keys(consent.storedProposal as object).sort(), [
        "carriedItemIds",
        "carry",
        "coverage",
        "historyBudgetTokens",
        "inlineLimitApplied",
        "payloadDigest",
        "route",
      ]);
      assert.lengthOf(result.codexTurns, 0);
      // The draft's upload stays for the next attempt; the refused claim's copy does not.
      assert.deepEqual(
        { pending: consent.pendingUploads, claimed: consent.claimedUploads },
        { pending: 1, claimed: 0 },
      );
    }),
  );

  it.live.each([
    { consent: "changed_draft", label: "a changed send" },
    { consent: "changed_draft_and_history", label: "a changed send and changed coverage" },
    { consent: "revision_not_saved", label: "a revision that could not be saved" },
  ] as const)("refuses an approval for $label without sending or overwriting it", ({ consent }) =>
    Effect.gen(function* () {
      const result = yield* runCarry({
        name: `consent-${consent}`,
        codexWindow: 32_000,
        sends: [{ mode: "whole" }],
        consent,
      });
      const outcome = result.consent!;
      assert.isTrue(Exit.isFailure(outcome.approval));
      assert.include(JSON.stringify(outcome.approval), "ProviderSwitchConsentStaleError");
      assert.include(
        JSON.stringify(outcome.approval),
        consent === "revision_not_saved" ? "revision_not_saved" : '"draft"',
      );
      assert.isFalse(outcome.wroteEvents);
      assert.lengthOf(result.codexTurns, 0);
      // The original approval stays exactly as the user gave it.
      assert.deepInclude(outcome.pending, { planId: "consent-a", status: "awaiting_consent" });
    }),
  );

  it.live.each([
    { consent: "changed_carry", label: "an omitted carry where whole was approved" },
    { consent: "changed_runtime_mode", label: "a changed runtime mode" },
  ] as const)("refuses an approval sent with $label", ({ consent }) =>
    Effect.gen(function* () {
      const result = yield* runCarry({
        name: `consent-${consent}`,
        codexWindow: 32_000,
        sends: [{ mode: "whole" }],
        consent,
      });
      assert.include(JSON.stringify(result.consent!.approval), '"draft"');
      assert.isFalse(result.consent!.wroteEvents);
      assert.lengthOf(result.codexTurns, 0);
    }),
  );

  it.live("releases the claimed upload when a busy thread refuses an approved switch", () =>
    Effect.gen(function* () {
      const result = yield* runCarry({
        name: "consent-busy",
        codexWindow: 32_000,
        sends: [{ mode: "whole" }],
        consent: "busy",
        consentUpload: true,
      });
      const consent = result.consent!;
      assert.isTrue(Exit.isFailure(consent.approval));
      assert.deepEqual(
        { pending: consent.pendingUploads, claimed: consent.claimedUploads },
        { pending: 1, claimed: 0 },
      );
      assert.deepInclude(consent.pending, { planId: "consent-a", status: "awaiting_consent" });
    }),
  );

  it.live("replays an accepted approved switch even after another send queues behind it", () =>
    Effect.gen(function* () {
      const result = yield* runCarry({
        name: "consent-replay-queued",
        codexWindow: 32_000,
        sends: [{ mode: "whole" }],
        consent: "replay_behind_queue",
      });
      assert.isTrue(Exit.isSuccess(result.consent!.approval));
    }),
  );

  it.live.each(["/goal finish the request", "/compact"])(
    "records nothing when Codex declines an approved %s switch's native history",
    (text) =>
      Effect.gen(function* () {
        const result = yield* runCarry({
          name: `consent-${text.slice(1, 5)}-declined`,
          codexWindow: 32_000,
          sends: [{ mode: "whole" }],
          firstSwitchText: text,
          codexInjects: true,
          codexPrepares: true,
          codexDeclinesInjection: true,
          consent: "approve",
        });
        const consent = result.consent!;
        assert.equal(consent.proposed.type, "awaiting_consent");
        // Only inline delivery defers on such a turn; native history is prepared before the send.
        assert.lengthOf(result.prepared, 1);
        assert.isTrue(Exit.isFailure(consent.approval));
        // Inline would only defer this turn's history, so nothing is offered in its place.
        assert.include(JSON.stringify(consent.approval), "not_approvable");
        assert.isFalse(result.projection.messages.some((message) => message.text === text));
        assert.lengthOf(result.codexTurns, 0);
      }),
  );

  it.live.each(["/goal finish the request", "/compact"])(
    "prepares an approved %s switch's native history before the send",
    (text) =>
      Effect.gen(function* () {
        const result = yield* runCarry({
          name: `consent-${text.slice(1, 5)}-prepared`,
          codexWindow: 32_000,
          sends: [{ mode: "whole" }],
          firstSwitchText: text,
          codexInjects: true,
          codexPrepares: true,
          consent: "approve",
        });
        assert.isTrue(Exit.isSuccess(result.consent!.approval));
        assert.lengthOf(result.prepared, 1);
        const { record } = handoffOf(result.projection);
        assert.equal(record.delivery?.status, "injected");
        assert.equal(record.delivery?.nativeThreadId, result.prepared[0]);
      }),
  );

  it.live("does not count an earlier failed turn's history as an approved send's delivery", () =>
    Effect.gen(function* () {
      const result = yield* runCarry({
        name: "consent-native-earlier-failed",
        codexWindow: 128_000,
        // Codex takes the first switch's history, then that turn fails. After a turn on Claude,
        // an approved goal switch returns to the same conversation, which now declines history.
        sends: [{ mode: "whole" }, { mode: "whole" }, { mode: "whole" }],
        laterSendsToEach: [CLAUDE_MODEL_SELECTION, CODEX_MODEL_SELECTION],
        laterSwitchTexts: ["Switch 2", "/goal finish the request"],
        codexInjects: true,
        codexPrepares: true,
        codexFailsFirstStart: true,
        codexDeclinesLater: true,
        consent: "approve",
        consentOnSwitch: 3,
      });
      // The approved history never reached Codex, so its turn does not run.
      assert.isFalse(
        result.codexTurns.some((turn) => turn.text.includes("/goal finish the request")),
      );
      const returned = latestRunOf(result.projection);
      assert.notEqual(returned.status, "completed");
    }),
  );

  it.live("lets a follow-up deliver history that an approved switch elsewhere never carried", () =>
    Effect.gen(function* () {
      const result = yield* runCarry({
        name: "consent-other-provider-follow-up",
        codexWindow: 128_000,
        // A goal switch to Codex defers its history; an approved switch to Claude follows.
        sends: [{ mode: "whole" }, { mode: "whole" }, { mode: "whole" }],
        firstSwitchText: "/goal finish the request",
        laterSendsToEach: [CLAUDE_MODEL_SELECTION, CODEX_MODEL_SELECTION],
        consent: "approve",
        consentOnSwitch: 2,
      });
      assert.isTrue(Exit.isSuccess(result.consent!.approval));
      const [, approved, followUp] = result.projection.runs.slice(-3);
      assert.isDefined(approved!.approvedSwitch);
      // Back on Codex, the plain follow-up is not held to the Claude switch's approval.
      assert.equal(followUp!.status, "completed");
      assert.include(result.codexTurns.at(-1)!.text, "Switch 3");
    }),
  );

  it.live(
    "keeps the approved selection when the live native window is larger than the preview",
    () =>
      Effect.gen(function* () {
        const result = yield* runCarry({
          name: "consent-native-larger-window",
          creationSource: "mobile",
          codexWindow: 128_000,
          previewWindow: 32_000,
          sends: [{ mode: "whole" }],
          codexInjects: true,
          codexPrepares: true,
          consent: "approve",
        });
        const { proposed, approval } = result.consent!;
        if (proposed.type !== "awaiting_consent") return assert.fail("Expected a preview");
        const first = proposed.plan.routes[0];
        if (first?.outcome !== "ready") return assert.fail("Expected a ready route");
        assert.isAbove(first.proposal.carry.omittedItems ?? 0, 0);
        assert.isTrue(Exit.isSuccess(approval), JSON.stringify(approval));
        const { record } = handoffOf(result.projection);
        assert.equal(record.delivery?.status, "injected");
        assert.deepEqual(deliveredItemIds(record), first.proposal.carriedItemIds);
        assert.lengthOf(result.codexTurns, 1);
      }),
  );

  it.live("prepares a native destination after approval and adopts it once", () =>
    Effect.gen(function* () {
      const result = yield* runCarry({
        name: "consent-native-adopt",
        codexWindow: 32_000,
        sends: [{ mode: "whole" }],
        codexInjects: true,
        codexPrepares: true,
        consent: "approve",
      });
      const consent = result.consent!;
      assert.isTrue(Exit.isSuccess(consent.approval));
      assert.lengthOf(result.prepared, 1);
      // Injected once, into the prepared destination, which the turn then resumed.
      const injected = result.injected.map((item) => JSON.stringify(item));
      assert.equal(new Set(injected).size, injected.length);
      assert.isAbove(injected.length, 0);
      assert.lengthOf(result.codexTurns, 1);
      assert.equal(result.codexTurns[0]!.nativeThreadId, result.prepared[0]);
      assert.notInclude(result.codexTurns[0]!.text, "ANSWER-6 ");
      const { record, carry, status } = handoffOf(result.projection);
      assert.equal(record.delivery?.status, "injected");
      assert.equal(latestRunOf(result.projection).status, "completed");
      // The handoff row reports what was delivered at dispatch, as one delivered at turn start.
      assert.equal(status, "completed");
      assert.isAbove(carry?.estimatedTokens ?? 0, 0);
      assert.isNumber(carry?.omittedItems);
    }),
  );

  it.live("keeps the native conversation a switch back to Codex continues", () =>
    Effect.gen(function* () {
      const result = yield* runCarry({
        name: "consent-native-return",
        codexWindow: 128_000,
        // Codex, then Claude, then an approved switch back to Codex.
        sends: [{ mode: "whole" }, { mode: "whole" }, { mode: "whole" }],
        laterSendsToEach: [CLAUDE_MODEL_SELECTION, CODEX_MODEL_SELECTION],
        codexInjects: true,
        codexPrepares: true,
        consent: "approve",
        consentOnSwitch: 3,
      });
      assert.isTrue(Exit.isSuccess(result.consent!.approval));
      // No detached thread replaces the conversation Codex already has.
      assert.lengthOf(result.prepared, 0);
      const [first, last] = [result.codexTurns[0]!, result.codexTurns.at(-1)!];
      assert.equal(last.nativeThreadId, first.nativeThreadId);
      assert.include(last.text, "Switch 3");
      assert.equal(latestRunOf(result.projection).status, "completed");
    }),
  );

  it.live("records every history record a prepared destination took with the send", () =>
    Effect.gen(function* () {
      const result = yield* runCarry({
        name: "consent-native-riding",
        codexWindow: 128_000,
        // The first switch never reaches Codex, so its record rides along with the approved one.
        sends: [{ mode: "whole" }, { mode: "whole" }],
        codexFailsFirstOpen: true,
        codexInjects: true,
        codexPrepares: true,
        consent: "approve",
        consentOnSwitch: 2,
      });
      assert.isTrue(Exit.isSuccess(result.consent!.approval));
      assert.lengthOf(result.prepared, 1);
      const switched = latestRunOf(result.projection);
      assert.equal(switched.status, "completed");
      assert.include(result.codexTurns.at(-1)!.text, "Switch 2");
      // The earlier switch's record and the delta since it were both injected into the prepared
      // destination and recorded with the send.
      const records = result.projection.contextHandoffs;
      assert.lengthOf(records, 2);
      for (const record of records) {
        assert.equal(record.delivery?.status, "injected");
        assert.equal(record.delivery?.nativeThreadId, result.prepared[0]);
      }
    }),
  );

  it.live("leaves no Codex session open for a send that fails before it is recorded", () =>
    Effect.gen(function* () {
      const result = yield* runCarry({
        name: "consent-native-upload-gone",
        codexWindow: 32_000,
        sends: [{ mode: "whole" }],
        codexInjects: true,
        codexPrepares: true,
        consent: "approve",
        consentUpload: true,
        consentUploadMissing: true,
      });
      assert.isTrue(Exit.isFailure(result.consent!.approval));
      assert.isFalse(result.projection.messages.some((message) => message.text === "Switch 1"));
      assert.lengthOf(result.codexTurns, 0);
      // A session opened only to prepare the destination was closed again.
      if (result.prepared.length > 0) assert.isNotEmpty(result.codexClosedSessions);
    }),
  );

  it.live("opens no destination for an approved send whose upload is gone", () =>
    Effect.gen(function* () {
      const result = yield* runCarry({
        name: "consent-native-upload-gone-early",
        codexWindow: 32_000,
        sends: [{ mode: "whole" }],
        codexInjects: true,
        codexPrepares: true,
        consent: "approve",
        consentUpload: true,
        consentUploadMissing: true,
      });
      assert.include(JSON.stringify(result.consent!.approval), "cannot be sent");
      assert.lengthOf(result.prepared, 0);
      assert.deepInclude(result.consent!.pending, {
        planId: "consent-a",
        status: "awaiting_consent",
      });
    }),
  );

  it.live("keeps a newer proposal when the destination refuses an older approved send", () =>
    Effect.gen(function* () {
      const result = yield* runCarry({
        name: "consent-native-refused-race",
        codexWindow: 32_000,
        sends: [{ mode: "whole" }],
        codexInjects: true,
        codexPrepares: true,
        codexDeclinesInjection: true,
        consent: "approve",
        reproposeWhilePreparing: true,
      });
      assert.isTrue(Exit.isFailure(result.consent!.approval));
      // The refusal's inline revision does not replace what the user previewed since.
      assert.deepInclude(result.consent!.pending, {
        planId: "consent-newer",
        status: "awaiting_consent",
      });
    }),
  );

  it.live("records the fork history a prepared destination took with a fork's switch", () =>
    Effect.gen(function* () {
      const result = yield* runCarry({
        name: "consent-native-fork",
        codexWindow: 128_000,
        sends: [{ mode: "whole" }],
        consentOnFork: true,
        codexInjects: true,
        codexPrepares: true,
        consent: "approve",
      });
      const fork = result.forkProjection!;
      assert.equal(fork.runs[0]!.status, "interrupted");
      assert.isTrue(Exit.isSuccess(result.consent!.approval));
      assert.lengthOf(result.prepared, 1);
      const switched = latestRunOf(fork);
      assert.equal(switched.status, "completed");
      // The fork's record and the switch's were each injected once and recorded once.
      const carried = fork.contextHandoffs.filter((handoff) => handoff.targetRunId === switched.id);
      assert.lengthOf(carried, 2);
      for (const record of carried) {
        assert.equal(record.delivery?.status, "injected");
        assert.equal(record.delivery?.nativeThreadId, result.prepared[0]);
      }
    }),
  );

  it.live("refuses a destination prepared for a run another send took, then sends once", () =>
    Effect.gen(function* () {
      const result = yield* runCarry({
        name: "consent-native-stale-run",
        codexWindow: 128_000,
        sends: [{ mode: "whole" }],
        codexInjects: true,
        codexPrepares: true,
        consent: "approve",
        racePreparedRun: true,
      });
      const refused = result.consent!.refusedFirst!;
      // The stale destination is refused before anything of the send is recorded.
      assert.isTrue(Exit.isFailure(refused.approval));
      assert.notInclude(refused.messages, "Switch 1");
      assert.deepInclude(refused.pending, { planId: "consent-a", status: "awaiting_consent" });
      assert.isNotEmpty(refused.codexClosedSessions);
      // Approving again prepares afresh and sends once.
      assert.isTrue(Exit.isSuccess(result.consent!.approval));
      const sent = result.codexTurns.filter((turn) => turn.text.includes("Switch 1"));
      assert.lengthOf(sent, 1);
      const switched = latestRunOf(result.projection);
      assert.equal(switched.status, "completed");
      for (const record of result.projection.contextHandoffs.filter(
        (handoff) => handoff.targetRunId === switched.id,
      )) {
        assert.equal(record.delivery?.status, "injected");
      }
    }),
  );

  it.live("records nothing when an approved native destination cannot be prepared", () =>
    Effect.gen(function* () {
      const result = yield* runCarry({
        name: "consent-native-unpreparable",
        codexWindow: 32_000,
        sends: [{ mode: "whole" }],
        // Codex takes injected history but has no detached destination to prepare.
        codexInjects: true,
        consent: "approve",
      });
      const consent = result.consent!;
      assert.isTrue(Exit.isFailure(consent.approval));
      assert.isFalse(result.projection.messages.some((message) => message.text === "Switch 1"));
      assert.lengthOf(result.codexTurns, 0);
      // Only the inline route remains, offered for fresh consent.
      assert.include(JSON.stringify(consent.approval), "ProviderSwitchConsentRevisedError");
      assert.equal(consent.pending?.proposal.route, "inline");
    }),
  );

  it.live.each([
    { label: "refuses history outright", decline: true },
    { label: "fails without saying whether history landed", decline: false },
  ])("records nothing when the prepared destination $label", ({ decline }) =>
    Effect.gen(function* () {
      const result = yield* runCarry({
        name: `consent-native-${decline ? "refused" : "uncertain"}`,
        codexWindow: 32_000,
        sends: [{ mode: "whole" }],
        codexInjects: true,
        codexPrepares: true,
        ...(decline ? { codexDeclinesInjection: true } : { failFirstInjection: true }),
        consent: "approve",
      });
      const consent = result.consent!;
      assert.isTrue(Exit.isFailure(consent.approval));
      // No visible turn: the send's message and run were never recorded.
      assert.isFalse(result.projection.messages.some((message) => message.text === "Switch 1"));
      assert.lengthOf(result.projection.runs, 6);
      assert.lengthOf(result.codexTurns, 0);
      assert.lengthOf(result.prepared, 1);
      if (decline) {
        // A revised inline plan awaits fresh consent, bound to the same draft.
        assert.include(JSON.stringify(consent.approval), "ProviderSwitchConsentRevisedError");
        assert.deepInclude(consent.pending, { planId: "consent-b", status: "awaiting_consent" });
        assert.equal(consent.pending?.proposal.route, "inline");
      } else {
        assert.include(JSON.stringify(consent.approval), "uncertain_delivery");
        assert.deepInclude(consent.pending, { planId: "consent-a", status: "awaiting_consent" });
      }
    }),
  );

  it.live.each([
    { label: "refused", consent: "tamper", sends: 0 },
    { label: "delivered", consent: "approve", sends: 2 },
  ] as const)(
    "treats a plain follow-up after an approved switch that $label as the approval requires",
    ({ consent, sends }) =>
      Effect.gen(function* () {
        const result = yield* runCarry({
          name: `consent-follow-up-${consent}`,
          codexWindow: 32_000,
          sends: [{ mode: "whole" }, undefined],
          laterSendsTo: CODEX_MODEL_SELECTION,
          consent,
        });
        // A follow-up never carries history the approval did not cover.
        assert.lengthOf(result.codexTurns, sends);
        if (consent === "tamper") {
          assert.equal(latestRunOf(result.projection).status, "failed");
          const [record] = result.projection.contextHandoffs.filter(
            (handoff) => handoff.history?.carry !== undefined,
          );
          assert.isUndefined(record?.delivery);
        }
      }),
  );

  it.live("sends a replayed approved switch once", () =>
    Effect.gen(function* () {
      const result = yield* runCarry({
        name: "consent-replay",
        codexWindow: 32_000,
        sends: [{ mode: "whole" }],
        consent: "replay",
      });
      assert.isTrue(Exit.isSuccess(result.consent!.approval));
      assert.lengthOf(result.codexTurns, 1);
      assert.isNull(result.consent!.pending);
    }),
  );

  it.live(
    "refuses at turn start when the approved payload no longer matches, without sending",
    () =>
      Effect.gen(function* () {
        const result = yield* runCarry({
          name: "consent-tampered",
          codexWindow: 32_000,
          sends: [{ mode: "whole" }],
          consent: "tamper",
        });
        const consent = result.consent!;
        assert.isTrue(Exit.isSuccess(consent.approval));
        assert.lengthOf(result.codexTurns, 0);
        const switched = latestRunOf(result.projection);
        assert.equal(switched.status, "failed");
        const error = result.projection.turnItems.find(
          (item) => item.runId === switched.id && item.type === "error",
        );
        assert.include(
          error?.type === "error" ? error.failure.message : "",
          "no longer matches what you approved",
        );
        const [record] = result.projection.contextHandoffs.filter(
          (handoff) => handoff.history?.carry !== undefined,
        );
        // Still pending, so a fresh approval can deliver it.
        assert.isUndefined(record?.delivery);
      }),
  );

  it.live("plans a summary switch without substituting messages first", () =>
    Effect.gen(function* () {
      const result = yield* runCarry({
        name: "plan-summary",
        codexWindow: 32_000,
        sends: [{ mode: "summary" }],
        planFirstSwitch: true,
      });
      assert.deepEqual(result.planned!.plan.routes, [{ route: "inline", outcome: "summary" }]);
    }),
  );

  it.live.each([
    { mode: "whole" },
    { mode: "messages" },
    { mode: "recent", tokens: 8_000 },
  ] as const)(
    "fails the turn with a visible error when not even the handoff's description fits: $mode",
    (carry) =>
      Effect.gen(function* () {
        const result = yield* runCarry({
          name: `envelope-only-${carry.mode}`,
          // Leaves about 100 tokens, less than the handoff's own description.
          codexWindow: 300,
          sends: [carry],
        });
        const switched = latestRunOf(result.projection);
        assert.equal(switched.status, "failed");
        assert.lengthOf(result.codexTurns, 0);
        const error = result.projection.turnItems.find(
          (item) => item.runId === switched.id && item.type === "error",
        );
        assert.equal(error?.type, "error");
        assert.include(
          error?.type === "error" ? error.failure.message : "",
          "too little context for a provider handoff",
        );
      }),
  );

  it.live("hands a fell-back switch's turn to the provider after it", () =>
    Effect.gen(function* () {
      const result = yield* runCarry({
        name: "fell-back-then-back",
        codexWindow: 32_000,
        sends: [{ mode: "whole" }, undefined],
        laterSendsTo: CLAUDE_MODEL_SELECTION,
      });
      assert.equal(latestRunOf(result.projection).status, "completed");
      assert.lengthOf(result.claudeTurnsAfterFirst, 1);
      // A carry never keeps a turn out of later history.
      assert.include(result.claudeTurnsAfterFirst[0]!.text, "Switch 1");
    }),
  );

  it.live.each([
    { label: "absent", carry: undefined, mode: "messages", window: 32_000 },
    { label: "messages", carry: { mode: "messages" }, mode: "messages", window: 32_000 },
    { label: "whole", carry: { mode: "whole" }, mode: "whole", window: 1_000_000 },
    {
      label: "recent",
      carry: { mode: "recent", tokens: 8_000 },
      mode: "recent",
      window: 1_000_000,
    },
  ] as const)(
    "delivers history to the receiving provider with carry: $label",
    ({ label, carry, mode, window }) =>
      Effect.gen(function* () {
        const result = yield* runCarry({ name: label, codexWindow: window, sends: [carry] });
        assert.equal(result.projection.runs.at(-1)?.status, "completed");
        const text = result.codexTurns[0]!.text;
        const kept = historyMarkers.map((marker) => text.includes(marker));
        const delivered = assertCountsMatchDelivery(result.projection);
        assert.equal(delivered.mode, mode);
        assert.include(text, "ANSWER-6 ");
        if (mode === "whole") {
          assert.notInclude(kept, false);
          assert.equal(delivered.omittedItems, 0);
        } else if (mode === "recent") {
          assert.equal(delivered.recentTokens, 8_000);
          // The newest items form one unbroken stretch, and everything before it is left out.
          assert.deepEqual(kept, kept.toSorted());
          assert.include(kept, false);
          assert.isAtMost(estimateTextTokens(text), 8_000 + 256);
          assert.include(text, "Selected the newest");
        } else {
          // Messages first never fails for size; it keeps the first request and the newest answer.
          assert.include(text, quotedText("Request 1"));
          assert.isAbove(delivered.omittedItems ?? 0, 0);
        }
      }),
  );

  it.live.each([
    { label: "lower total cap", connection: 32_000, limit: 300, scope: "total", fits: false },
    { label: "higher total cap", connection: 300, limit: 64_000, scope: "total", fits: true },
    {
      label: "new context only",
      connection: 300,
      limit: 300,
      scope: "body_after_prefix",
      fits: true,
    },
  ] as const)("uses the thread compaction policy for provider-switch handoff $label", (scenario) =>
    Effect.gen(function* () {
      const result = yield* runCarry({
        name: scenario.label.replaceAll(" ", "-"),
        codexWindow: 64_000,
        connectionCompactionLimit: scenario.connection,
        codexCompaction: { limit: scenario.limit, scope: scenario.scope },
        sends: [{ mode: "whole" }],
      });
      assert.equal(latestRunOf(result.projection).status, scenario.fits ? "completed" : "failed");
      if (scenario.fits) {
        assert.equal(handoffOf(result.projection).carry?.omittedItems, 0);
        assert.lengthOf(result.codexTurns, 1);
        for (const marker of historyMarkers) assert.include(result.codexTurns[0]!.text, marker);
      } else {
        assert.lengthOf(result.codexTurns, 0);
      }
    }),
  );

  it.live("keeps a queued switch's carry until it starts", () =>
    Effect.gen(function* () {
      const result = yield* runCarry({
        name: "queued-recent",
        codexWindow: 1_000_000,
        sends: [{ mode: "recent", tokens: 8_000 }],
        queueFirstSwitch: true,
      });
      assert.equal(result.projection.runs.at(-1)?.status, "completed");
      const carry = assertCountsMatchDelivery(result.projection);
      assert.equal(carry.mode, "recent");
      assert.isAbove(carry.omittedItems ?? 0, 0);
      assert.notInclude(result.codexTurns[0]!.text, quotedText("Request 1"));
    }),
  );

  it.live("rejects a recent stretch under 4k tokens at the command", () =>
    Effect.gen(function* () {
      const error = yield* runCarry({
        name: "rejected-recent-under-4k",
        codexWindow: 1_000_000,
        sends: [{ mode: "recent", tokens: 1_000 }],
      }).pipe(Effect.flip);
      assert.instanceOf(error, Orchestrator.OrchestratorDispatchError);
      assert.equal(error.commandId, CommandId.make("context-carry:Switch 1"));
      assert.include(String(error.cause), "4,000");
    }),
  );

  it.live.each([
    { label: "sent directly", queued: false },
    { label: "queued behind a run", queued: true },
  ])("summarizes a full-thread switch natively when available ($label)", ({ queued }) =>
    Effect.gen(function* () {
      const nativeCalls = yield* Ref.make<
        ReadonlyArray<{
          readonly cwd: string;
          readonly sourceDriver: ProviderDriverKind;
          readonly nativeSessionId: string;
          readonly nativeTurnId: string;
          readonly modelSelection: ModelSelection;
        }>
      >([]);
      const portableCalls = yield* Ref.make(0);
      const summaryMarkdown =
        "## Handoff Summary\n\n- Goal: preserve carry semantics across switches.";
      const textGenerationLayer = Layer.mock(TextGeneration.TextGeneration)({
        generateNativeHandoffSummary: (input) =>
          Ref.update(nativeCalls, (calls) => [...calls, input]).pipe(
            Effect.as({ summary: summaryMarkdown }),
          ),
        generateMessageSummary: () =>
          Ref.update(portableCalls, (count) => count + 1).pipe(
            Effect.as({ summary: "portable should not run" }),
          ),
      });
      const result = yield* runCarry({
        name: `summary-native${queued ? "-queued" : ""}`,
        codexWindow: 128_000,
        sends: [{ mode: "summary" }],
        queueFirstSwitch: queued,
        textGenerationLayer,
      });
      const switched = latestRunOf(result.projection);
      assert.equal(switched.status, "completed");
      assert.lengthOf(result.codexTurns, 1);
      const text = result.codexTurns[0]!.text;
      assert.include(text, quotedText(summaryMarkdown));
      assert.include(text, "weave_thread_read");
      assert.include(text, "Switch 1");
      assert.notInclude(text, "ANSWER-1 ");

      const calls = yield* Ref.get(nativeCalls);
      assert.lengthOf(calls, 1);
      assert.equal(calls[0]!.cwd, result.cwd);
      assert.equal(calls[0]!.sourceDriver, CLAUDE_DRIVER);
      assert.deepEqual(calls[0]!.modelSelection, CLAUDE_MODEL_SELECTION);
      assert.equal(yield* Ref.get(portableCalls), 0);

      const { record, carry } = handoffOf(result.projection);
      const row = result.projection.turnItems.find(
        (item) =>
          item.type === "handoff" &&
          item.contextHandoffId === record.id &&
          item.runId === switched.id,
      );
      assert.equal(row?.status, "completed");
      assert.deepEqual(carry, {
        mode: "summary",
        coveredItems: 12,
        estimatedTokens: carry!.estimatedTokens,
      });
      assert.isAbove(carry!.estimatedTokens ?? 0, 0);
      assert.isUndefined(carry!.fellBack);
      assert.include(record.summaryText, quotedText(summaryMarkdown));
      assert.deepEqual(deliveredItemIds(record), []);
    }),
  );

  it.live(
    "carries contextCarry on same-provider folder moves and runs native summary in the source folder cwd",
    () =>
      Effect.gen(function* () {
        const originalCwd = yield* checkpointWorkspace("folder-move-carry-src");
        const movedCwd = yield* checkpointWorkspace("folder-move-carry-dst");
        const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const nativeSummaryCwds = yield* Ref.make<ReadonlyArray<string>>([]);
        const summaryMarkdown = "## Folder Move Summary\n\n- Work continues in new worktree.";
        const textGenerationLayer = Layer.mock(TextGeneration.TextGeneration)({
          generateNativeHandoffSummary: (input) =>
            Ref.update(nativeSummaryCwds, (cwds) => [...cwds, input.cwd]).pipe(
              Effect.as({ summary: summaryMarkdown }),
            ),
        });
        const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
          makeTestAdapter({
            instanceId: CLAUDE_MODEL_SELECTION.instanceId,
            driver: CLAUDE_DRIVER,
            capabilities: ClaudeProviderCapabilitiesV2,
            modelSelection: CLAUDE_MODEL_SELECTION,
            responseByRunOrdinal: {
              1: "Finished initial work in folder A.",
              2: "Continued in folder B with summary.",
            },
            capturedTurns,
          }),
          makeTestAdapter({
            instanceId: CODEX_MODEL_SELECTION.instanceId,
            driver: CODEX_DRIVER,
            capabilities: CodexProviderCapabilitiesV2,
            modelSelection: CODEX_MODEL_SELECTION,
            responseByRunOrdinal: {},
            capturedTurns,
          }),
        ]);
        const folderThreadId = ThreadId.make("thread:folder-move-carry");
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make("folder-move-carry:create"),
            threadId: folderThreadId,
            projectId,
            title: "Folder move carry",
            modelSelection: CLAUDE_MODEL_SELECTION,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: originalCwd,
            createdBy: "user",
            creationSource: "web",
          });
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("folder-move-carry:turn-1"),
            threadId: folderThreadId,
            messageId: MessageId.make("folder-move-carry:msg-1"),
            text: "Work in original folder",
            attachments: [],
            modelSelection: CLAUDE_MODEL_SELECTION,
            origin: { kind: "user" },
            createdBy: "user",
            creationSource: "web",
            dispatchMode: { type: "start_immediately" },
          });
          yield* waitForIdle(folderThreadId);
          yield* worker.drain();

          yield* orchestrator.dispatch({
            type: "thread.metadata.update",
            commandId: CommandId.make("folder-move-carry:move"),
            threadId: folderThreadId,
            branch: "feature/folder-move",
            worktreePath: movedCwd,
            expectedWorktreePath: originalCwd,
          });
          yield* worker.drain();

          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("folder-move-carry:turn-2"),
            threadId: folderThreadId,
            messageId: MessageId.make("folder-move-carry:msg-2"),
            text: "Continue in moved folder",
            attachments: [],
            modelSelection: CLAUDE_MODEL_SELECTION,
            contextCarry: { mode: "summary" },
            origin: { kind: "user" },
            createdBy: "user",
            creationSource: "web",
            dispatchMode: { type: "start_immediately" },
          });
          yield* waitForIdle(folderThreadId);
          yield* worker.drain();

          const projection = yield* orchestrator.getThreadProjection(folderThreadId);
          const cwds = yield* Ref.get(nativeSummaryCwds);
          assert.deepEqual(cwds, [originalCwd]);
          const turns = yield* Ref.get(capturedTurns);
          assert.lengthOf(turns, 2);
          assert.include(turns[1]!.text, quotedText(summaryMarkdown));
          const handoffRow = projection.turnItems.find(
            (item) => item.type === "handoff" && item.runId === latestRunOf(projection).id,
          );
          assert.equal(handoffRow?.type, "handoff");
          assert.equal(handoffRow?.status, "completed");
          assert.equal(
            handoffRow?.type === "handoff" ? handoffRow.carry?.mode : undefined,
            "summary",
          );
          assert.isUndefined(
            handoffRow?.type === "handoff" ? handoffRow.carry?.fellBack : undefined,
          );
        }).pipe(
          Effect.provide(
            ProviderReplayHarness.layerWithRegistry(
              { name: "folder-move-carry" },
              layerRegistry,
            ).pipe(Layer.provide(textGenerationLayer)),
          ),
        );
      }),
  );

  it.live(
    "applies pendingContextCarry on an imported thread's first turn, emits its handoff row, and clears pendingContextCarry",
    () =>
      Effect.gen(function* () {
        const cwd = yield* checkpointWorkspace("imported-carry");
        const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const summaryMarkdown = "## Imported Summary\n\n- Continued from laptop.";
        const textGenerationLayer = Layer.mock(TextGeneration.TextGeneration)({
          generateMessageSummary: () => Effect.succeed({ summary: summaryMarkdown }),
        });
        const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
          makeTestAdapter({
            instanceId: CLAUDE_MODEL_SELECTION.instanceId,
            driver: CLAUDE_DRIVER,
            capabilities: ClaudeProviderCapabilitiesV2,
            modelSelection: CLAUDE_MODEL_SELECTION,
            responseByRunOrdinal: { 1: "Resumed imported thread." },
            capturedTurns,
          }),
          makeTestAdapter({
            instanceId: CODEX_MODEL_SELECTION.instanceId,
            driver: CODEX_DRIVER,
            capabilities: CodexProviderCapabilitiesV2,
            modelSelection: CODEX_MODEL_SELECTION,
            responseByRunOrdinal: {},
            capturedTurns,
          }),
        ]);
        const importedThreadId = ThreadId.make("thread:imported-pending-carry");
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const sink = yield* EventSink.EventSinkV2;
          const at = DateTime.makeUnsafe("2026-12-01T10:00:00Z");
          yield* sink.write({
            events: [
              {
                id: EventId.make("imported-carry:created"),
                type: "thread.created",
                threadId: importedThreadId,
                providerInstanceId: CLAUDE_MODEL_SELECTION.instanceId,
                occurredAt: at,
                payload: {
                  id: importedThreadId,
                  projectId,
                  title: "Imported carry thread",
                  providerInstanceId: CLAUDE_MODEL_SELECTION.instanceId,
                  modelSelection: CLAUDE_MODEL_SELECTION,
                  runtimeMode: "full-access",
                  interactionMode: "default",
                  branch: null,
                  worktreePath: cwd,
                  activeProviderThreadId: null,
                  historyOrigin: "v1_import",
                  pendingContextCarry: { mode: "summary" },
                  lineage: {
                    parentThreadId: null,
                    relationshipToParent: null,
                    rootThreadId: importedThreadId,
                  },
                  forkedFrom: null,
                  createdBy: "user",
                  creationSource: "server",
                  createdAt: at,
                  updatedAt: at,
                  archivedAt: null,
                  settledOverride: null,
                  settledAt: null,
                  lastVisitedAt: null,
                  deletedAt: null,
                },
              },
              ...importedMessageEvents({
                prefix: "imported-carry",
                threadId: importedThreadId,
                index: 0,
                message: {
                  role: "user",
                  text: "Original task from laptop",
                  createdAt: "2026-12-01T09:50:00Z",
                },
              }),
              ...importedMessageEvents({
                prefix: "imported-carry",
                threadId: importedThreadId,
                index: 1,
                message: {
                  role: "assistant",
                  text: "Original answer from laptop",
                  createdAt: "2026-12-01T09:51:00Z",
                },
              }),
            ],
          });

          // Dispatch without command.contextCarry: should honor pendingContextCarry: { mode: "summary" }.
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("imported-carry:first"),
            threadId: importedThreadId,
            messageId: MessageId.make("imported-carry:first-msg"),
            text: "Continue here",
            attachments: [],
            modelSelection: CLAUDE_MODEL_SELECTION,
            origin: { kind: "user" },
            createdBy: "user",
            creationSource: "web",
            dispatchMode: { type: "start_immediately" },
          });
          yield* waitForIdle(importedThreadId);
          yield* worker.drain();

          const projection = yield* orchestrator.getThreadProjection(importedThreadId);
          assert.isUndefined(projection.thread.pendingContextCarry);
          const turns = yield* Ref.get(capturedTurns);
          assert.lengthOf(turns, 1);
          assert.include(turns[0]!.text, quotedText(summaryMarkdown));
          const handoffRow = projection.turnItems.find(
            (item) => item.type === "handoff" && item.runId === latestRunOf(projection).id,
          );
          assert.equal(handoffRow?.type, "handoff");
          assert.equal(handoffRow?.title, "Imported context");
          assert.equal(handoffRow?.status, "completed");
          assert.equal(
            handoffRow?.type === "handoff" ? handoffRow.carry?.mode : undefined,
            "summary",
          );
          assert.equal(
            handoffRow?.type === "handoff" ? handoffRow.carry?.coveredItems : undefined,
            2,
          );
        }).pipe(
          Effect.provide(
            ProviderReplayHarness.layerWithRegistry({ name: "imported-carry" }, layerRegistry).pipe(
              Layer.provide(textGenerationLayer),
            ),
          ),
        );
      }),
  );

  it.live(
    "preserves pendingContextCarry for older clients' implicit whole on a normal send and honors explicit whole override",
    () =>
      Effect.gen(function* () {
        const cwd = yield* checkpointWorkspace("imported-carry-compat");
        const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const summaryMarkdown = "## Imported Summary\n\n- Preserved across older client send.";
        const textGenerationLayer = Layer.mock(TextGeneration.TextGeneration)({
          generateMessageSummary: () => Effect.succeed({ summary: summaryMarkdown }),
        });
        const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
          makeTestAdapter({
            instanceId: CLAUDE_MODEL_SELECTION.instanceId,
            driver: CLAUDE_DRIVER,
            capabilities: ClaudeProviderCapabilitiesV2,
            modelSelection: CLAUDE_MODEL_SELECTION,
            responseByRunOrdinal: { 1: "Handled imported turn." },
            capturedTurns,
          }),
          makeTestAdapter({
            instanceId: CODEX_MODEL_SELECTION.instanceId,
            driver: CODEX_DRIVER,
            capabilities: CodexProviderCapabilitiesV2,
            modelSelection: CODEX_MODEL_SELECTION,
            responseByRunOrdinal: {},
            capturedTurns,
          }),
        ]);
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const sink = yield* EventSink.EventSinkV2;
          const at = DateTime.makeUnsafe("2026-12-01T10:00:00Z");

          const seedImported = (id: ThreadId, prefix: string) =>
            sink.write({
              events: [
                {
                  id: EventId.make(`${prefix}:created`),
                  type: "thread.created",
                  threadId: id,
                  providerInstanceId: CLAUDE_MODEL_SELECTION.instanceId,
                  occurredAt: at,
                  payload: {
                    id,
                    projectId,
                    title: `Imported ${prefix}`,
                    providerInstanceId: CLAUDE_MODEL_SELECTION.instanceId,
                    modelSelection: CLAUDE_MODEL_SELECTION,
                    runtimeMode: "full-access",
                    interactionMode: "default",
                    branch: null,
                    worktreePath: cwd,
                    activeProviderThreadId: null,
                    historyOrigin: "v1_import",
                    pendingContextCarry: { mode: "summary" },
                    lineage: {
                      parentThreadId: null,
                      relationshipToParent: null,
                      rootThreadId: id,
                    },
                    forkedFrom: null,
                    createdBy: "user",
                    creationSource: "server",
                    createdAt: at,
                    updatedAt: at,
                    archivedAt: null,
                    settledOverride: null,
                    settledAt: null,
                    lastVisitedAt: null,
                    deletedAt: null,
                  },
                },
                ...importedMessageEvents({
                  prefix,
                  threadId: id,
                  index: 0,
                  message: {
                    role: "user",
                    text: "VERBATIM_IMPORTED_SECRET_PROMPT",
                    createdAt: "2026-12-01T09:50:00Z",
                  },
                }),
                ...importedMessageEvents({
                  prefix,
                  threadId: id,
                  index: 1,
                  message: {
                    role: "assistant",
                    text: "VERBATIM_IMPORTED_SECRET_REPLY",
                    createdAt: "2026-12-01T09:51:00Z",
                  },
                }),
              ],
            });

          // 1. Older client implicit whole on normal send preserves pendingContextCarry: summary.
          const olderNormalId = ThreadId.make("thread:compat-older-normal");
          yield* seedImported(olderNormalId, "compat-older-normal");
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("compat-older-normal:first"),
            threadId: olderNormalId,
            messageId: MessageId.make("compat-older-normal:msg"),
            text: "Normal send from older client",
            attachments: [],
            modelSelection: CLAUDE_MODEL_SELECTION,
            contextCarry: { mode: "whole" },
            origin: { kind: "user" },
            createdBy: "user",
            creationSource: "web",
            dispatchMode: { type: "start_immediately" },
          });
          yield* waitForIdle(olderNormalId);
          yield* worker.drain();

          // 2. Stage-3 explicit whole override replaces pendingContextCarry: summary with whole.
          const explicitWholeId = ThreadId.make("thread:compat-explicit-whole");
          yield* seedImported(explicitWholeId, "compat-explicit-whole");
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("compat-explicit-whole:first"),
            threadId: explicitWholeId,
            messageId: MessageId.make("compat-explicit-whole:msg"),
            text: "Explicit whole from Stage-3 client",
            attachments: [],
            modelSelection: CLAUDE_MODEL_SELECTION,
            contextCarry: { mode: "whole" },
            contextCarryExplicit: true,
            origin: { kind: "user" },
            createdBy: "user",
            creationSource: "web",
            dispatchMode: { type: "start_immediately" },
          });
          yield* waitForIdle(explicitWholeId);
          yield* worker.drain();

          const turns = yield* Ref.get(capturedTurns);
          assert.lengthOf(turns, 2);
          assert.include(turns[0]!.text, quotedText(summaryMarkdown));
          assert.notInclude(turns[0]!.text, "VERBATIM_IMPORTED_SECRET_PROMPT");
          assert.notInclude(turns[1]!.text, summaryMarkdown);
          assert.include(turns[1]!.text, "VERBATIM_IMPORTED_SECRET_PROMPT");
          assert.include(turns[1]!.text, "VERBATIM_IMPORTED_SECRET_REPLY");
        }).pipe(
          Effect.provide(
            ProviderReplayHarness.layerWithRegistry(
              { name: "imported-carry-compat" },
              layerRegistry,
            ).pipe(Layer.provide(textGenerationLayer)),
          ),
        );
      }),
  );

  it.live(
    "keeps both separately-draining queued sends on folder B's provider thread and checkpoint scope after a folder move",
    () =>
      Effect.gen(function* () {
        const folderA = yield* checkpointWorkspace("queued-move-a");
        const folderB = yield* checkpointWorkspace("queued-move-b");
        const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const holdFirstTurn = yield* Deferred.make<void>();
        const releaseFirstTurn = yield* Deferred.make<void>();
        const nativeThreadGeneration = yield* Ref.make(0);
        const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
          makeTestAdapter({
            instanceId: CLAUDE_MODEL_SELECTION.instanceId,
            driver: CLAUDE_DRIVER,
            capabilities: ClaudeProviderCapabilitiesV2,
            modelSelection: CLAUDE_MODEL_SELECTION,
            responseByRunOrdinal: {
              1: "Finished turn 1 in folder A.",
              2: "Turn 2 fails and holds queue.",
              3: "Finished queued turn 1 in folder B.",
              4: "Finished queued turn 2 in folder B.",
            },
            capturedTurns,
            failedRunOrdinals: new Set([2]),
            holdRunOrdinal: 2,
            holdFirstTurn,
            releaseFirstTurn,
            nativeThreadGeneration,
          }),
          makeTestAdapter({
            instanceId: CODEX_MODEL_SELECTION.instanceId,
            driver: CODEX_DRIVER,
            capabilities: CodexProviderCapabilitiesV2,
            modelSelection: CODEX_MODEL_SELECTION,
            responseByRunOrdinal: {},
            capturedTurns,
          }),
        ]);
        const queuedMoveThreadId = ThreadId.make("thread:queued-folder-move-two");
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make("queued-move:create"),
            threadId: queuedMoveThreadId,
            projectId,
            title: "Queued folder move",
            modelSelection: CLAUDE_MODEL_SELECTION,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: folderA,
            createdBy: "user",
            creationSource: "web",
          });
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("queued-move:turn-1"),
            threadId: queuedMoveThreadId,
            messageId: MessageId.make("queued-move:msg-1"),
            text: "Completed work in folder A",
            attachments: [],
            modelSelection: CLAUDE_MODEL_SELECTION,
            origin: { kind: "user" },
            createdBy: "user",
            creationSource: "web",
            dispatchMode: { type: "start_immediately" },
          });
          yield* waitForIdle(queuedMoveThreadId);
          yield* worker.drain();

          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("queued-move:turn-2"),
            threadId: queuedMoveThreadId,
            messageId: MessageId.make("queued-move:msg-2"),
            text: "Active work in folder A that will fail and hold queue",
            attachments: [],
            modelSelection: CLAUDE_MODEL_SELECTION,
            origin: { kind: "user" },
            createdBy: "user",
            creationSource: "web",
            dispatchMode: { type: "start_immediately" },
          });
          yield* Deferred.await(holdFirstTurn);

          // Queue two same-provider messages while in folder A; the second has an attachment so
          // queuedRunBatch drains them as two separate runs.
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("queued-move:queue-1"),
            threadId: queuedMoveThreadId,
            messageId: MessageId.make("queued-move:qmsg-1"),
            text: "First queued follow-up",
            attachments: [],
            modelSelection: CLAUDE_MODEL_SELECTION,
            origin: { kind: "user" },
            createdBy: "user",
            creationSource: "web",
            dispatchMode: { type: "queue_after_active" },
          });
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("queued-move:queue-2"),
            threadId: queuedMoveThreadId,
            messageId: MessageId.make("queued-move:qmsg-2"),
            text: "Second queued follow-up with attachment",
            attachments: [
              {
                type: "file",
                id: "att-separate-drain",
                name: "note.txt",
                mimeType: "text/plain",
                sizeBytes: 12,
              } satisfies ChatAttachment,
            ],
            modelSelection: CLAUDE_MODEL_SELECTION,
            origin: { kind: "user" },
            createdBy: "user",
            creationSource: "web",
            dispatchMode: { type: "queue_after_active" },
          });

          // Release turn 2 -> fails and holds the queued runs so the thread becomes idle for folder move.
          yield* Deferred.succeed(releaseFirstTurn, undefined);
          yield* waitForIdle(queuedMoveThreadId);
          yield* worker.drain();

          // Move thread to folder B via agent worktree handoff while the two runs sit queued,
          // then resume the queue.
          yield* orchestrator.dispatch({
            type: "thread.metadata.update",
            commandId: CommandId.make("queued-move:move"),
            threadId: queuedMoveThreadId,
            branch: "feature/moved-b",
            worktreePath: folderB,
            expectedWorktreePath: folderA,
            workspaceChange: "agent-handoff",
          });
          yield* orchestrator.dispatch({
            type: "queue.resume",
            commandId: CommandId.make("queued-move:resume"),
            threadId: queuedMoveThreadId,
          });
          yield* waitForIdle(queuedMoveThreadId);
          yield* worker.drain();

          const projection = yield* orchestrator.getThreadProjection(queuedMoveThreadId);
          const completedRuns = projection.runs
            .filter((run) => run.status === "completed")
            .toSorted((a, b) => a.ordinal - b.ordinal);
          assert.lengthOf(completedRuns, 3);
          const [runA, runQ1, runQ2] = completedRuns;
          assert.notEqual(runQ1!.providerThreadId, runA!.providerThreadId);
          assert.equal(runQ2!.providerThreadId, runQ1!.providerThreadId);
          const scopeOf = (run: (typeof completedRuns)[number]) => {
            const rootNode = projection.nodes.find((node) => node.id === run.rootNodeId);
            return projection.checkpointScopes.find(
              (scope) => scope.id === rootNode?.checkpointScopeId,
            );
          };
          assert.equal(scopeOf(runA!)?.cwd, folderA);
          assert.equal(scopeOf(runQ1!)?.cwd, folderB);
          assert.equal(scopeOf(runQ2!)?.cwd, folderB);
          assert.equal(scopeOf(runQ2!)?.providerThreadId, runQ1!.providerThreadId);
        }).pipe(
          Effect.provide(
            ProviderReplayHarness.layerWithRegistry({ name: "queued-folder-move" }, layerRegistry),
          ),
        );
      }),
  );

  it.live(
    "preserves imported pendingContextCarry across a pre-start failure, honors explicit override and /clear, and marks failed non-summary rows failed",
    () =>
      Effect.gen(function* () {
        const cwd = yield* checkpointWorkspace("imported-retry-failure");
        const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const failSessionOpen = yield* Ref.make(true);
        const summaryMarkdown = "## Retried Summary\n\n- Survived first-turn start failure.";
        const textGenerationLayer = Layer.mock(TextGeneration.TextGeneration)({
          generateMessageSummary: () => Effect.succeed({ summary: summaryMarkdown }),
        });
        const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
          makeTestAdapter({
            instanceId: CLAUDE_MODEL_SELECTION.instanceId,
            driver: CLAUDE_DRIVER,
            capabilities: ClaudeProviderCapabilitiesV2,
            modelSelection: CLAUDE_MODEL_SELECTION,
            responseByRunOrdinal: {
              1: "Turn 1 reply.",
              2: "Turn 2 reply after retry.",
            },
            capturedTurns,
            failSessionOpen,
          }),
          makeTestAdapter({
            instanceId: CODEX_MODEL_SELECTION.instanceId,
            driver: CODEX_DRIVER,
            capabilities: CodexProviderCapabilitiesV2,
            modelSelection: CODEX_MODEL_SELECTION,
            responseByRunOrdinal: {},
            capturedTurns,
          }),
        ]);
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const sink = yield* EventSink.EventSinkV2;
          const at = DateTime.makeUnsafe("2026-12-01T10:00:00Z");
          const seedImported = (
            id: ThreadId,
            prefix: string,
            pendingContextCarry: OrchestrationV2ContextCarry,
          ) =>
            sink.write({
              events: [
                {
                  id: EventId.make(`${prefix}:created`),
                  type: "thread.created",
                  threadId: id,
                  providerInstanceId: CLAUDE_MODEL_SELECTION.instanceId,
                  occurredAt: at,
                  payload: {
                    id,
                    projectId,
                    title: `Imported ${prefix}`,
                    providerInstanceId: CLAUDE_MODEL_SELECTION.instanceId,
                    modelSelection: CLAUDE_MODEL_SELECTION,
                    runtimeMode: "full-access",
                    interactionMode: "default",
                    branch: null,
                    worktreePath: cwd,
                    activeProviderThreadId: null,
                    historyOrigin: "v1_import",
                    pendingContextCarry,
                    lineage: {
                      parentThreadId: null,
                      relationshipToParent: null,
                      rootThreadId: id,
                    },
                    forkedFrom: null,
                    createdBy: "user",
                    creationSource: "server",
                    createdAt: at,
                    updatedAt: at,
                    archivedAt: null,
                    settledOverride: null,
                    settledAt: null,
                    lastVisitedAt: null,
                    deletedAt: null,
                  },
                },
                ...importedMessageEvents({
                  prefix,
                  threadId: id,
                  index: 0,
                  message: {
                    role: "user",
                    text: "ORIGINAL_RETRY_USER_TEXT",
                    createdAt: "2026-12-01T09:50:00Z",
                  },
                }),
                ...importedMessageEvents({
                  prefix,
                  threadId: id,
                  index: 1,
                  message: {
                    role: "assistant",
                    text: "ORIGINAL_RETRY_ASSISTANT_TEXT",
                    createdAt: "2026-12-01T09:51:00Z",
                  },
                }),
              ],
            });

          // 1. Summary import -> Turn 1 fails pre-start -> retry with older-client implicit whole still delivers Summary.
          const retrySummaryId = ThreadId.make("thread:retry-summary");
          yield* seedImported(retrySummaryId, "retry-summary", { mode: "summary" });
          yield* Ref.set(failSessionOpen, true);
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("retry-summary:fail-1"),
            threadId: retrySummaryId,
            messageId: MessageId.make("retry-summary:msg-1"),
            text: "First attempt that fails",
            attachments: [],
            modelSelection: CLAUDE_MODEL_SELECTION,
            origin: { kind: "user" },
            createdBy: "user",
            creationSource: "web",
            dispatchMode: { type: "start_immediately" },
          });
          yield* waitForIdle(retrySummaryId);
          yield* worker.drain();
          const afterFailure = yield* orchestrator.getThreadProjection(retrySummaryId);
          assert.deepEqual(afterFailure.thread.pendingContextCarry, { mode: "summary" });
          const failedRunRow = afterFailure.turnItems.find(
            (item) => item.type === "handoff" && item.runId === latestRunOf(afterFailure).id,
          );
          assert.equal(failedRunRow?.status, "failed");

          yield* Ref.set(failSessionOpen, false);
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("retry-summary:retry-2"),
            threadId: retrySummaryId,
            messageId: MessageId.make("retry-summary:msg-2"),
            text: "Retry after failure",
            attachments: [],
            modelSelection: CLAUDE_MODEL_SELECTION,
            contextCarry: { mode: "whole" },
            origin: { kind: "user" },
            createdBy: "user",
            creationSource: "web",
            dispatchMode: { type: "start_immediately" },
          });
          yield* waitForIdle(retrySummaryId);
          yield* worker.drain();
          const afterRetry = yield* orchestrator.getThreadProjection(retrySummaryId);
          assert.isUndefined(afterRetry.thread.pendingContextCarry);

          // 2. Summary import -> Turn 1 fails -> retry with explicit whole override honors Whole.
          const retryOverrideId = ThreadId.make("thread:retry-override");
          yield* seedImported(retryOverrideId, "retry-override", { mode: "summary" });
          yield* Ref.set(failSessionOpen, true);
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("retry-override:fail-1"),
            threadId: retryOverrideId,
            messageId: MessageId.make("retry-override:msg-1"),
            text: "First attempt fails",
            attachments: [],
            modelSelection: CLAUDE_MODEL_SELECTION,
            origin: { kind: "user" },
            createdBy: "user",
            creationSource: "web",
            dispatchMode: { type: "start_immediately" },
          });
          yield* waitForIdle(retryOverrideId);
          yield* worker.drain();
          yield* Ref.set(failSessionOpen, false);
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("retry-override:retry-2"),
            threadId: retryOverrideId,
            messageId: MessageId.make("retry-override:msg-2"),
            text: "Retry with explicit whole",
            attachments: [],
            modelSelection: CLAUDE_MODEL_SELECTION,
            contextCarry: { mode: "whole" },
            contextCarryExplicit: true,
            origin: { kind: "user" },
            createdBy: "user",
            creationSource: "web",
            dispatchMode: { type: "start_immediately" },
          });
          yield* waitForIdle(retryOverrideId);
          yield* worker.drain();

          // 3. Summary import -> /clear starts fresh without carrying imported history.
          const clearImportId = ThreadId.make("thread:clear-import");
          yield* seedImported(clearImportId, "clear-import", { mode: "summary" });
          yield* Ref.set(failSessionOpen, false);
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("clear-import:fresh"),
            threadId: clearImportId,
            messageId: MessageId.make("clear-import:msg"),
            text: "Start fresh",
            attachments: [],
            modelSelection: CLAUDE_MODEL_SELECTION,
            freshContext: true,
            origin: { kind: "user" },
            createdBy: "user",
            creationSource: "web",
            dispatchMode: { type: "start_immediately" },
          });
          yield* waitForIdle(clearImportId);
          yield* worker.drain();
          const afterClear = yield* orchestrator.getThreadProjection(clearImportId);
          assert.isUndefined(afterClear.thread.pendingContextCarry);

          // 4. Non-Summary (whole) import pre-start failure does NOT leave "Imported context" completed with carried coverage.
          const nonSummaryFailId = ThreadId.make("thread:non-summary-prestart-fail");
          yield* seedImported(nonSummaryFailId, "non-summary-fail", { mode: "whole" });
          yield* Ref.set(failSessionOpen, true);
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("non-summary-fail:turn-1"),
            threadId: nonSummaryFailId,
            messageId: MessageId.make("non-summary-fail:msg-1"),
            text: "Will fail before start",
            attachments: [],
            modelSelection: CLAUDE_MODEL_SELECTION,
            origin: { kind: "user" },
            createdBy: "user",
            creationSource: "web",
            dispatchMode: { type: "start_immediately" },
          });
          yield* waitForIdle(nonSummaryFailId);
          yield* worker.drain();
          const afterNonSummaryFail = yield* orchestrator.getThreadProjection(nonSummaryFailId);
          const nonSummaryRow = afterNonSummaryFail.turnItems.find(
            (item) => item.type === "handoff" && item.runId === latestRunOf(afterNonSummaryFail).id,
          );
          assert.equal(nonSummaryRow?.type, "handoff");
          assert.equal(nonSummaryRow?.status, "failed");
          assert.isUndefined(nonSummaryRow?.type === "handoff" ? nonSummaryRow.carry : undefined);

          const turns = yield* Ref.get(capturedTurns);
          assert.lengthOf(turns, 3);
          assert.include(turns[0]!.text, quotedText(summaryMarkdown));
          assert.notInclude(turns[0]!.text, "ORIGINAL_RETRY_USER_TEXT");
          assert.notInclude(turns[1]!.text, summaryMarkdown);
          assert.include(turns[1]!.text, "ORIGINAL_RETRY_USER_TEXT");
          assert.notInclude(turns[2]!.text, summaryMarkdown);
          assert.notInclude(turns[2]!.text, "ORIGINAL_RETRY_USER_TEXT");
        }).pipe(
          Effect.provide(
            ProviderReplayHarness.layerWithRegistry(
              { name: "imported-retry-failure" },
              layerRegistry,
            ).pipe(Layer.provide(textGenerationLayer)),
          ),
        );
      }),
  );

  it.live(
    "preserves imported pendingContextCarry across unsuccessful /compact and deferred /goal on the first turn",
    () =>
      Effect.gen(function* () {
        const cwd = yield* checkpointWorkspace("imported-compact-goal");
        const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const summaryMarkdown = "## Deferred Summary\n\n- Kept across /compact and /goal.";
        const textGenerationLayer = Layer.mock(TextGeneration.TextGeneration)({
          generateMessageSummary: () => Effect.succeed({ summary: summaryMarkdown }),
        });
        const failCompactOnce = yield* Ref.make(true);
        const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
          makeTestAdapter({
            instanceId: CLAUDE_MODEL_SELECTION.instanceId,
            driver: CLAUDE_DRIVER,
            capabilities: ClaudeProviderCapabilitiesV2,
            modelSelection: CLAUDE_MODEL_SELECTION,
            responseByRunOrdinal: {
              1: "First turn response.",
              2: "Follow-up response.",
            },
            capturedTurns,
            failStartOnce: failCompactOnce,
          }),
          makeTestAdapter({
            instanceId: CODEX_MODEL_SELECTION.instanceId,
            driver: CODEX_DRIVER,
            capabilities: CodexProviderCapabilitiesV2,
            modelSelection: CODEX_MODEL_SELECTION,
            responseByRunOrdinal: {},
            capturedTurns,
          }),
        ]);
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const sink = yield* EventSink.EventSinkV2;
          const at = DateTime.makeUnsafe("2026-12-01T10:00:00Z");
          const seedImported = (id: ThreadId, prefix: string) =>
            sink.write({
              events: [
                {
                  id: EventId.make(`${prefix}:created`),
                  type: "thread.created",
                  threadId: id,
                  providerInstanceId: CLAUDE_MODEL_SELECTION.instanceId,
                  occurredAt: at,
                  payload: {
                    id,
                    projectId,
                    title: `Imported ${prefix}`,
                    providerInstanceId: CLAUDE_MODEL_SELECTION.instanceId,
                    modelSelection: CLAUDE_MODEL_SELECTION,
                    runtimeMode: "full-access",
                    interactionMode: "default",
                    branch: null,
                    worktreePath: cwd,
                    activeProviderThreadId: null,
                    historyOrigin: "v1_import",
                    pendingContextCarry: { mode: "summary" },
                    lineage: {
                      parentThreadId: null,
                      relationshipToParent: null,
                      rootThreadId: id,
                    },
                    forkedFrom: null,
                    createdBy: "user",
                    creationSource: "server",
                    createdAt: at,
                    updatedAt: at,
                    archivedAt: null,
                    settledOverride: null,
                    settledAt: null,
                    lastVisitedAt: null,
                    deletedAt: null,
                  },
                },
                ...importedMessageEvents({
                  prefix,
                  threadId: id,
                  index: 0,
                  message: {
                    role: "user",
                    text: "IMPORTED_BEFORE_COMPACT_OR_GOAL",
                    createdAt: "2026-12-01T09:50:00Z",
                  },
                }),
                ...importedMessageEvents({
                  prefix,
                  threadId: id,
                  index: 1,
                  message: {
                    role: "assistant",
                    text: "IMPORTED_REPLY_BEFORE_COMPACT_OR_GOAL",
                    createdAt: "2026-12-01T09:51:00Z",
                  },
                }),
              ],
            });

          // 1. Unsuccessful /compact (empty thread before local conversation) preserves Summary for follow-up.
          const compactThreadId = ThreadId.make("thread:imported-compact");
          yield* seedImported(compactThreadId, "imported-compact");
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("imported-compact:compact"),
            threadId: compactThreadId,
            messageId: MessageId.make("imported-compact:msg-1"),
            text: "/compact",
            attachments: [],
            modelSelection: CLAUDE_MODEL_SELECTION,
            origin: { kind: "user" },
            createdBy: "user",
            creationSource: "web",
            dispatchMode: { type: "start_immediately" },
          });
          yield* waitForIdle(compactThreadId);
          yield* worker.drain();
          const afterCompact = yield* orchestrator.getThreadProjection(compactThreadId);
          assert.equal(latestRunOf(afterCompact).status, "failed");
          assert.deepEqual(afterCompact.thread.pendingContextCarry, { mode: "summary" });

          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("imported-compact:followup"),
            threadId: compactThreadId,
            messageId: MessageId.make("imported-compact:msg-2"),
            text: "Normal follow-up after compact",
            attachments: [],
            modelSelection: CLAUDE_MODEL_SELECTION,
            contextCarry: { mode: "whole" },
            origin: { kind: "user" },
            createdBy: "user",
            creationSource: "web",
            dispatchMode: { type: "start_immediately" },
          });
          yield* waitForIdle(compactThreadId);
          yield* worker.drain();
          assert.isUndefined(
            (yield* orchestrator.getThreadProjection(compactThreadId)).thread.pendingContextCarry,
          );

          // 2. Deferred /goal on first turn preserves Summary for follow-up.
          const goalThreadId = ThreadId.make("thread:imported-goal");
          yield* seedImported(goalThreadId, "imported-goal");
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("imported-goal:goal"),
            threadId: goalThreadId,
            messageId: MessageId.make("imported-goal:msg-1"),
            text: "/goal keep tests passing",
            attachments: [],
            modelSelection: CLAUDE_MODEL_SELECTION,
            origin: { kind: "user" },
            createdBy: "user",
            creationSource: "web",
            dispatchMode: { type: "start_immediately" },
          });
          yield* waitForIdle(goalThreadId);
          yield* worker.drain();
          const afterGoal = yield* orchestrator.getThreadProjection(goalThreadId);
          assert.equal(latestRunOf(afterGoal).status, "completed");
          assert.deepEqual(afterGoal.thread.pendingContextCarry, { mode: "summary" });

          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("imported-goal:followup"),
            threadId: goalThreadId,
            messageId: MessageId.make("imported-goal:msg-2"),
            text: "Normal follow-up after goal",
            attachments: [],
            modelSelection: CLAUDE_MODEL_SELECTION,
            contextCarry: { mode: "whole" },
            origin: { kind: "user" },
            createdBy: "user",
            creationSource: "web",
            dispatchMode: { type: "start_immediately" },
          });
          yield* waitForIdle(goalThreadId);
          yield* worker.drain();
          assert.isUndefined(
            (yield* orchestrator.getThreadProjection(goalThreadId)).thread.pendingContextCarry,
          );

          const turns = yield* Ref.get(capturedTurns);
          assert.lengthOf(turns, 3);
          // Turn 0: follow-up after failed /compact -> delivered Summary!
          assert.include(turns[0]!.text, quotedText(summaryMarkdown));
          // Turn 1: /goal itself -> deferred inline context.
          assert.equal(turns[1]!.text, "/goal keep tests passing");
          // Turn 2: follow-up after /goal -> delivered Summary!
          assert.include(turns[2]!.text, quotedText(summaryMarkdown));
        }).pipe(
          Effect.provide(
            ProviderReplayHarness.layerWithRegistry(
              { name: "imported-compact-goal" },
              layerRegistry,
            ).pipe(Layer.provide(textGenerationLayer)),
          ),
        );
      }),
  );

  it.live(
    "preserves pendingContextCarry after a completed /goal across a folder change and a failed same-folder follow-up",
    () =>
      Effect.gen(function* () {
        const folderA = yield* checkpointWorkspace("imported-goal-folder-a");
        const folderB = yield* checkpointWorkspace("imported-goal-folder-b");
        const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const summaryMarkdown = "## Post-Goal Summary\n\n- Preserved after /goal.";
        const textGenerationLayer = Layer.mock(TextGeneration.TextGeneration)({
          generateMessageSummary: () => Effect.succeed({ summary: summaryMarkdown }),
        });
        const failFollowupOnce = yield* Ref.make(false);
        const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
          makeTestAdapter({
            instanceId: CLAUDE_MODEL_SELECTION.instanceId,
            driver: CLAUDE_DRIVER,
            capabilities: ClaudeProviderCapabilitiesV2,
            modelSelection: CLAUDE_MODEL_SELECTION,
            responseByRunOrdinal: {
              1: "Goal set.",
              2: "Second turn response.",
              3: "Retry response.",
            },
            capturedTurns,
            failStartOnce: failFollowupOnce,
          }),
          makeTestAdapter({
            instanceId: CODEX_MODEL_SELECTION.instanceId,
            driver: CODEX_DRIVER,
            capabilities: CodexProviderCapabilitiesV2,
            modelSelection: CODEX_MODEL_SELECTION,
            responseByRunOrdinal: {},
            capturedTurns,
          }),
        ]);
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const sink = yield* EventSink.EventSinkV2;
          const at = DateTime.makeUnsafe("2026-12-01T10:00:00Z");
          const seedImported = (id: ThreadId, prefix: string) =>
            sink.write({
              events: [
                {
                  id: EventId.make(`${prefix}:created`),
                  type: "thread.created",
                  threadId: id,
                  providerInstanceId: CLAUDE_MODEL_SELECTION.instanceId,
                  occurredAt: at,
                  payload: {
                    id,
                    projectId,
                    title: `Imported ${prefix}`,
                    providerInstanceId: CLAUDE_MODEL_SELECTION.instanceId,
                    modelSelection: CLAUDE_MODEL_SELECTION,
                    runtimeMode: "full-access",
                    interactionMode: "default",
                    branch: null,
                    worktreePath: folderA,
                    activeProviderThreadId: null,
                    historyOrigin: "v1_import",
                    pendingContextCarry: { mode: "summary" },
                    lineage: {
                      parentThreadId: null,
                      relationshipToParent: null,
                      rootThreadId: id,
                    },
                    forkedFrom: null,
                    createdBy: "user",
                    creationSource: "server",
                    createdAt: at,
                    updatedAt: at,
                    archivedAt: null,
                    settledOverride: null,
                    settledAt: null,
                    lastVisitedAt: null,
                    deletedAt: null,
                  },
                },
                ...importedMessageEvents({
                  prefix,
                  threadId: id,
                  index: 0,
                  message: {
                    role: "user",
                    text: "IMPORTED_WORK_BEFORE_GOAL",
                    createdAt: "2026-12-01T09:50:00Z",
                  },
                }),
                ...importedMessageEvents({
                  prefix,
                  threadId: id,
                  index: 1,
                  message: {
                    role: "assistant",
                    text: "IMPORTED_ANSWER_BEFORE_GOAL",
                    createdAt: "2026-12-01T09:51:00Z",
                  },
                }),
              ],
            });

          // Subcase 1: /goal completes, then thread changes folders, then an older client sends
          // implicit `{ mode: "whole" }` (no `contextCarryExplicit`) -> preserves Summary.
          const folderThreadId = ThreadId.make("thread:imported-goal-folder");
          yield* seedImported(folderThreadId, "imported-goal-folder");
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("imported-goal-folder:goal"),
            threadId: folderThreadId,
            messageId: MessageId.make("imported-goal-folder:msg-1"),
            text: "/goal ship stage 3",
            attachments: [],
            modelSelection: CLAUDE_MODEL_SELECTION,
            origin: { kind: "user" },
            createdBy: "user",
            creationSource: "web",
            dispatchMode: { type: "start_immediately" },
          });
          yield* waitForIdle(folderThreadId);
          yield* worker.drain();
          assert.deepEqual(
            (yield* orchestrator.getThreadProjection(folderThreadId)).thread.pendingContextCarry,
            { mode: "summary" },
          );

          yield* orchestrator.dispatch({
            type: "thread.metadata.update",
            commandId: CommandId.make("imported-goal-folder:move"),
            threadId: folderThreadId,
            branch: "feature/folder-b",
            worktreePath: folderB,
          });
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("imported-goal-folder:followup"),
            threadId: folderThreadId,
            messageId: MessageId.make("imported-goal-folder:msg-2"),
            text: "Continue in folder B",
            attachments: [],
            modelSelection: CLAUDE_MODEL_SELECTION,
            contextCarry: { mode: "whole" },
            origin: { kind: "user" },
            createdBy: "user",
            creationSource: "web",
            dispatchMode: { type: "start_immediately" },
          });
          yield* waitForIdle(folderThreadId);
          yield* worker.drain();
          assert.isUndefined(
            (yield* orchestrator.getThreadProjection(folderThreadId)).thread.pendingContextCarry,
          );

          // Subcase 2: /goal completes, same-folder follow-up fails before acceptance ->
          // pendingContextCarry stays `{ mode: "summary" }`, and the retry delivers Summary.
          const failThreadId = ThreadId.make("thread:imported-goal-fail-followup");
          yield* seedImported(failThreadId, "imported-goal-fail");
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("imported-goal-fail:goal"),
            threadId: failThreadId,
            messageId: MessageId.make("imported-goal-fail:msg-1"),
            text: "/goal stay resilient",
            attachments: [],
            modelSelection: CLAUDE_MODEL_SELECTION,
            origin: { kind: "user" },
            createdBy: "user",
            creationSource: "web",
            dispatchMode: { type: "start_immediately" },
          });
          yield* waitForIdle(failThreadId);
          yield* worker.drain();
          assert.deepEqual(
            (yield* orchestrator.getThreadProjection(failThreadId)).thread.pendingContextCarry,
            { mode: "summary" },
          );

          yield* Ref.set(failFollowupOnce, true);
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("imported-goal-fail:attempt-1"),
            threadId: failThreadId,
            messageId: MessageId.make("imported-goal-fail:msg-2"),
            text: "Follow-up that fails pre-start",
            attachments: [],
            modelSelection: CLAUDE_MODEL_SELECTION,
            contextCarry: { mode: "whole" },
            origin: { kind: "user" },
            createdBy: "user",
            creationSource: "web",
            dispatchMode: { type: "start_immediately" },
          });
          yield* waitForIdle(failThreadId);
          yield* worker.drain();
          const afterFailedFollowup = yield* orchestrator.getThreadProjection(failThreadId);
          assert.equal(latestRunOf(afterFailedFollowup).status, "failed");
          assert.deepEqual(afterFailedFollowup.thread.pendingContextCarry, { mode: "summary" });

          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("imported-goal-fail:retry"),
            threadId: failThreadId,
            messageId: MessageId.make("imported-goal-fail:msg-3"),
            text: "Retry after failed follow-up",
            attachments: [],
            modelSelection: CLAUDE_MODEL_SELECTION,
            contextCarry: { mode: "whole" },
            origin: { kind: "user" },
            createdBy: "user",
            creationSource: "web",
            dispatchMode: { type: "start_immediately" },
          });
          yield* waitForIdle(failThreadId);
          yield* worker.drain();
          assert.isUndefined(
            (yield* orchestrator.getThreadProjection(failThreadId)).thread.pendingContextCarry,
          );

          const turns = yield* Ref.get(capturedTurns);
          assert.lengthOf(turns, 4);
          // Turn 0: /goal on folderThreadId
          assert.equal(turns[0]!.text, "/goal ship stage 3");
          // Turn 1: folder-B follow-up with implicit whole -> preserved Summary!
          assert.include(turns[1]!.text, quotedText(summaryMarkdown));
          assert.notInclude(turns[1]!.text, "IMPORTED_WORK_BEFORE_GOAL");
          // Turn 2: /goal on failThreadId
          assert.equal(turns[2]!.text, "/goal stay resilient");
          // Turn 3: retry after failed same-folder follow-up -> preserved Summary!
          assert.include(turns[3]!.text, quotedText(summaryMarkdown));
          assert.notInclude(turns[3]!.text, "IMPORTED_WORK_BEFORE_GOAL");
        }).pipe(
          Effect.provide(
            ProviderReplayHarness.layerWithRegistry(
              { name: "imported-goal-folder-and-fail" },
              layerRegistry,
            ).pipe(Layer.provide(textGenerationLayer)),
          ),
        );
      }),
  );

  it.live(
    "triggers workspaceChanged when a restored native session's folder changes before its first local run",
    () =>
      Effect.gen(function* () {
        const folderA = yield* checkpointWorkspace("restored-native-a");
        const folderB = yield* checkpointWorkspace("restored-native-b");
        const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const summaryMarkdown = "## Restored Folder Move Summary\n\n- Fresh conversation in B.";
        const textGenerationLayer = Layer.mock(TextGeneration.TextGeneration)({
          generateMessageSummary: () => Effect.succeed({ summary: summaryMarkdown }),
        });
        const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
          makeTestAdapter({
            instanceId: CLAUDE_MODEL_SELECTION.instanceId,
            driver: CLAUDE_DRIVER,
            capabilities: ClaudeProviderCapabilitiesV2,
            modelSelection: CLAUDE_MODEL_SELECTION,
            responseByRunOrdinal: { 1: "Fresh reply in folder B." },
            capturedTurns,
          }),
          makeTestAdapter({
            instanceId: CODEX_MODEL_SELECTION.instanceId,
            driver: CODEX_DRIVER,
            capabilities: CodexProviderCapabilitiesV2,
            modelSelection: CODEX_MODEL_SELECTION,
            responseByRunOrdinal: {},
            capturedTurns,
          }),
        ]);
        const restoredThreadId = ThreadId.make("thread:restored-native-folder-move");
        const restoredProviderThreadId = ProviderThreadId.make("provider-thread:restored-in-a");
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const sink = yield* EventSink.EventSinkV2;
          const at = DateTime.makeUnsafe("2026-12-01T10:00:00Z");
          yield* sink.write({
            events: [
              {
                id: EventId.make("restored-move:created"),
                type: "thread.created",
                threadId: restoredThreadId,
                providerInstanceId: CLAUDE_MODEL_SELECTION.instanceId,
                occurredAt: at,
                payload: {
                  id: restoredThreadId,
                  projectId,
                  title: "Restored native session thread",
                  providerInstanceId: CLAUDE_MODEL_SELECTION.instanceId,
                  modelSelection: CLAUDE_MODEL_SELECTION,
                  runtimeMode: "full-access",
                  interactionMode: "default",
                  branch: null,
                  worktreePath: folderA,
                  activeProviderThreadId: restoredProviderThreadId,
                  historyOrigin: "v1_import",
                  lineage: {
                    parentThreadId: null,
                    relationshipToParent: null,
                    rootThreadId: restoredThreadId,
                  },
                  forkedFrom: null,
                  createdBy: "user",
                  creationSource: "server",
                  createdAt: at,
                  updatedAt: at,
                  archivedAt: null,
                  settledOverride: null,
                  settledAt: null,
                  lastVisitedAt: null,
                  deletedAt: null,
                },
              },
              {
                id: EventId.make("restored-move:pt"),
                type: "provider-thread.updated",
                threadId: restoredThreadId,
                driver: CLAUDE_DRIVER,
                providerInstanceId: CLAUDE_MODEL_SELECTION.instanceId,
                occurredAt: at,
                payload: {
                  id: restoredProviderThreadId,
                  driver: CLAUDE_DRIVER,
                  providerInstanceId: CLAUDE_MODEL_SELECTION.instanceId,
                  providerSessionId: null,
                  appThreadId: restoredThreadId,
                  ownerNodeId: null,
                  nativeThreadRef: {
                    driver: CLAUDE_DRIVER,
                    nativeId: "native-restored-in-a",
                    strength: "strong",
                  },
                  nativeConversationHeadRef: null,
                  status: "idle",
                  firstRunOrdinal: null,
                  lastRunOrdinal: null,
                  handoffIds: [],
                  forkedFrom: null,
                  nativeMetadata: { importedHistory: true as const, restoredCwd: folderA },
                  createdAt: at,
                  updatedAt: at,
                },
              },
              ...importedMessageEvents({
                prefix: "restored-move",
                threadId: restoredThreadId,
                index: 0,
                message: {
                  role: "user",
                  text: "Work done before transfer",
                  createdAt: "2026-12-01T09:50:00Z",
                },
              }),
              ...importedMessageEvents({
                prefix: "restored-move",
                threadId: restoredThreadId,
                index: 1,
                message: {
                  role: "assistant",
                  text: "Result before transfer",
                  createdAt: "2026-12-01T09:51:00Z",
                },
              }),
            ],
          });

          // Change folder from A to B BEFORE the first local run.
          yield* orchestrator.dispatch({
            type: "thread.metadata.update",
            commandId: CommandId.make("restored-move:move"),
            threadId: restoredThreadId,
            branch: "feature/in-b",
            worktreePath: folderB,
            expectedWorktreePath: folderA,
          });
          yield* worker.drain();

          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("restored-move:first"),
            threadId: restoredThreadId,
            messageId: MessageId.make("restored-move:msg"),
            text: "Start in folder B",
            attachments: [],
            modelSelection: CLAUDE_MODEL_SELECTION,
            contextCarry: { mode: "summary" },
            contextCarryExplicit: true,
            origin: { kind: "user" },
            createdBy: "user",
            creationSource: "web",
            dispatchMode: { type: "start_immediately" },
          });
          yield* waitForIdle(restoredThreadId);
          yield* worker.drain();

          const projection = yield* orchestrator.getThreadProjection(restoredThreadId);
          const run = latestRunOf(projection);
          assert.notEqual(run.providerThreadId, restoredProviderThreadId);
          const scope = projection.checkpointScopes.find(
            (candidate) => candidate.kind === "root_run" && candidate.nodeId === run.rootNodeId,
          );
          assert.equal(scope?.cwd, folderB);
          const turns = yield* Ref.get(capturedTurns);
          assert.lengthOf(turns, 1);
          assert.include(turns[0]!.text, quotedText(summaryMarkdown));
        }).pipe(
          Effect.provide(
            ProviderReplayHarness.layerWithRegistry(
              { name: "restored-native-folder-move" },
              layerRegistry,
            ).pipe(Layer.provide(textGenerationLayer)),
          ),
        );
      }),
  );

  it.live(
    "uses portable transcript summary with >12k input when native summary fails and on delta switches",
    () =>
      Effect.gen(function* () {
        const writerSelection: ModelSelection = {
          instanceId: CLAUDE_MODEL_SELECTION.instanceId,
          model: "claude-haiku-4-5",
        };
        const nativeAttempts = yield* Ref.make(0);
        const portableInputs = yield* Ref.make<
          ReadonlyArray<{
            readonly message: string;
            readonly purpose?: "handoff";
            readonly modelSelection: ModelSelection;
          }>
        >([]);
        const textGenerationLayer = Layer.mock(TextGeneration.TextGeneration)({
          generateNativeHandoffSummary: () =>
            Ref.update(nativeAttempts, (count) => count + 1).pipe(
              Effect.andThen(
                Effect.fail(
                  new TextGenerationError({
                    operation: "generateNativeHandoffSummary",
                    detail: "native fork unsupported",
                  }),
                ),
              ),
            ),
          generateMessageSummary: (input) =>
            Ref.update(portableInputs, (inputs) => [
              ...inputs,
              {
                message: input.message,
                ...(input.purpose === undefined ? {} : { purpose: input.purpose }),
                modelSelection: input.modelSelection,
              },
            ]).pipe(Effect.as({ summary: `## Portable Summary (${input.message.length} chars)` })),
        });
        const result = yield* runCarry({
          name: "summary-portable-and-delta",
          codexWindow: 128_000,
          // First switch: full-thread to Codex (native fails -> portable). Second: delta back to Claude.
          sends: [{ mode: "summary" }, { mode: "summary" }],
          laterSendsTo: CLAUDE_MODEL_SELECTION,
          textGenerationLayer,
          serverSettings: { textGenerationModelSelection: writerSelection },
        });
        assert.equal(latestRunOf(result.projection).status, "completed");
        // Native is attempted only for the first (full-thread) switch, never for the delta switch.
        assert.equal(yield* Ref.get(nativeAttempts), 1);
        const inputs = yield* Ref.get(portableInputs);
        assert.lengthOf(inputs, 2);
        // Full-thread portable input must not be truncated to 12,000 chars (~54k chars of history).
        assert.isAbove(inputs[0]!.message.length, 40_000);
        assert.include(inputs[0]!.message, "Request 1");
        assert.include(inputs[0]!.message, "ANSWER-6 ");
        assert.equal(inputs[0]!.purpose, "handoff");
        assert.deepInclude(inputs[0]!.modelSelection, writerSelection);
        // Delta switch summarizes only the delta since Claude last participated.
        assert.equal(inputs[1]!.purpose, "handoff");
        assert.include(inputs[1]!.message, "Switch 1");
        assert.deepInclude(inputs[1]!.modelSelection, writerSelection);

        assert.include(result.codexTurns[0]!.text, "## Portable Summary (");
        assert.include(result.claudeTurnsAfterFirst[0]!.text, "## Portable Summary (");
      }),
  );

  it.live.each([
    { label: "summary generation fails", summary: null },
    { label: "summary returns empty text", summary: "   " },
  ])("falls back to messages first and marks fellBack when $label", ({ label, summary }) =>
    Effect.gen(function* () {
      const textGenerationLayer = Layer.mock(TextGeneration.TextGeneration)({
        generateNativeHandoffSummary: () =>
          Effect.fail(
            new TextGenerationError({
              operation: "generateNativeHandoffSummary",
              detail: "native fork unsupported",
            }),
          ),
        generateMessageSummary: () =>
          summary === null
            ? Effect.fail(
                new TextGenerationError({
                  operation: "generateMessageSummary",
                  detail: "summarizer offline",
                }),
              )
            : Effect.succeed({ summary }),
      });
      const result = yield* runCarry({
        name: `summary-fallback-${label.replaceAll(" ", "-")}`,
        codexWindow: 32_000,
        sends: [{ mode: "summary" }],
        textGenerationLayer,
      });
      const switched = latestRunOf(result.projection);
      assert.equal(switched.status, "completed");
      assert.lengthOf(result.codexTurns, 1);
      const text = result.codexTurns[0]!.text;
      for (const kept of ["Context handoff", quotedText("Request 1"), "ANSWER-6 ", "Switch 1"]) {
        assert.include(text, kept);
      }
      const { record, carry } = handoffOf(result.projection);
      const row = result.projection.turnItems.find(
        (item) =>
          item.type === "handoff" &&
          item.contextHandoffId === record.id &&
          item.runId === switched.id,
      );
      assert.equal(row?.status, "completed");
      assert.deepInclude(carry, { mode: "summary", coveredItems: 12, fellBack: true });
      assert.isAbove(carry?.omittedItems ?? 0, 0);
      assert.isAbove(carry?.estimatedTokens ?? 0, 0);
      assert.isFalse(
        result.projection.turnItems.some(
          (item) => item.runId === switched.id && item.type === "error",
        ),
      );
    }),
  );

  it.live("settles a running summary handoff row to failed when interrupted mid-summary", () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const textGenerationLayer = Layer.mock(TextGeneration.TextGeneration)({
        generateNativeHandoffSummary: () =>
          Deferred.succeed(started, undefined).pipe(
            Effect.andThen(Deferred.await(release)),
            Effect.as({ summary: "Late summary after interrupt" }),
          ),
      });
      const result = yield* runCarry({
        name: "summary-interrupted",
        codexWindow: 128_000,
        sends: [{ mode: "summary" }],
        textGenerationLayer,
        interruptWhileSummarizing: { started, release },
      });
      const switched = latestRunOf(result.projection);
      assert.equal(switched.status, "interrupted");
      assert.lengthOf(result.codexTurns, 0);
      const handoffRow = result.projection.turnItems.find(
        (item) => item.type === "handoff" && item.runId === switched.id,
      );
      assert.equal(handoffRow?.status, "failed");
    }),
  );

  it.live.each(["prepared-run.fail", "thread.archive"] as const)(
    "settles a running summary handoff row to failed when a preparing switch ends via %s",
    (action) =>
      Effect.gen(function* () {
        const cwd = yield* checkpointWorkspace(`context-carry-preparing-${action}`);
        const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
          makeTestAdapter({
            instanceId: CLAUDE_MODEL_SELECTION.instanceId,
            driver: CLAUDE_DRIVER,
            capabilities: ClaudeProviderCapabilitiesV2,
            modelSelection: CLAUDE_MODEL_SELECTION,
            responseByRunOrdinal: { 1: "Claude reply" },
            capturedTurns,
          }),
          makeTestAdapter({
            instanceId: CODEX_MODEL_SELECTION.instanceId,
            driver: CODEX_DRIVER,
            capabilities: CodexProviderCapabilitiesV2,
            modelSelection: CODEX_MODEL_SELECTION,
            responseByRunOrdinal: {},
            capturedTurns,
          }),
        ]);
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make(`preparing-${action}:create`),
            threadId: carryThreadId,
            projectId,
            title: "Preparing summary handoff",
            modelSelection: CLAUDE_MODEL_SELECTION,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            createdBy: "user",
            creationSource: "web",
          });
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make(`preparing-${action}:first`),
            threadId: carryThreadId,
            messageId: MessageId.make(`preparing-${action}:first`),
            text: "Start on Claude",
            attachments: [],
            modelSelection: CLAUDE_MODEL_SELECTION,
            origin: { kind: "user" },
            createdBy: "user",
            creationSource: "web",
            dispatchMode: { type: "start_immediately" },
          });
          yield* waitForIdle(carryThreadId);
          yield* worker.drain();

          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make(`preparing-${action}:switch`),
            threadId: carryThreadId,
            messageId: MessageId.make(`preparing-${action}:switch`),
            text: "Switch to Codex while preparing workspace",
            attachments: [],
            modelSelection: CODEX_MODEL_SELECTION,
            origin: { kind: "user" },
            createdBy: "user",
            creationSource: "web",
            dispatchMode: { type: "defer_start" },
            contextCarry: { mode: "summary" },
          });
          const before = yield* orchestrator.getThreadProjection(carryThreadId);
          const preparingRun = latestRunOf(before);
          assert.equal(preparingRun.status, "preparing");
          const runningHandoff = before.turnItems.find(
            (item) => item.type === "handoff" && item.runId === preparingRun.id,
          );
          assert.equal(runningHandoff?.status, "running");

          if (action === "prepared-run.fail") {
            yield* orchestrator.dispatch({
              type: "prepared-run.fail",
              commandId: CommandId.make("preparing-fail:end"),
              threadId: carryThreadId,
              runId: preparingRun.id,
              failure: makeProviderFailure({
                class: "validation_error",
                message: "Workspace setup failed",
              }),
            });
          } else {
            yield* orchestrator.dispatch({
              type: "thread.archive",
              commandId: CommandId.make("preparing-archive:end"),
              threadId: carryThreadId,
            });
          }

          const after = yield* orchestrator.getThreadProjection(carryThreadId);
          const settledHandoff = after.turnItems.find(
            (item) => item.type === "handoff" && item.runId === preparingRun.id,
          );
          assert.equal(settledHandoff?.status, "failed");
          assert.isNotNull(settledHandoff?.completedAt);
        }).pipe(
          Effect.provide(
            ProviderReplayHarness.layerWithRegistry(
              {
                name: `context-carry-preparing-${action}`,
                runtimePolicyOverride: {
                  cwd,
                  approvalPolicy: "never",
                  sandboxPolicy: { type: "readOnly" },
                },
              },
              layerRegistry,
            ),
          ),
        );
      }),
  );

  it.live(
    "does not leave a deferred /compact summary handoff row running when native injection declines",
    () =>
      Effect.gen(function* () {
        const cwd = yield* checkpointWorkspace("context-carry-compact-declined-inject");
        const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const summaryMarkdown = "## Summary\n\n- Keep carry pending across declined /compact.";
        const textGenerationLayer = Layer.mock(TextGeneration.TextGeneration)({
          generateNativeHandoffSummary: () => Effect.succeed({ summary: summaryMarkdown }),
        });
        const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
          makeTestAdapter({
            instanceId: CLAUDE_MODEL_SELECTION.instanceId,
            driver: CLAUDE_DRIVER,
            capabilities: ClaudeProviderCapabilitiesV2,
            modelSelection: CLAUDE_MODEL_SELECTION,
            responseByRunOrdinal: { 1: "Initial Claude answer" },
            capturedTurns,
          }),
          makeTestAdapter({
            instanceId: CODEX_MODEL_SELECTION.instanceId,
            driver: CODEX_DRIVER,
            capabilities: CodexProviderCapabilitiesV2,
            modelSelection: CODEX_MODEL_SELECTION,
            responseByRunOrdinal: {},
            capturedTurns,
            declineInjection: true,
          }),
        ]);
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make("compact-declined:create"),
            threadId: carryThreadId,
            projectId,
            title: "Declined inject on /compact",
            modelSelection: CLAUDE_MODEL_SELECTION,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            createdBy: "user",
            creationSource: "web",
          });
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("compact-declined:first"),
            threadId: carryThreadId,
            messageId: MessageId.make("compact-declined:first"),
            text: "First Claude turn",
            attachments: [],
            modelSelection: CLAUDE_MODEL_SELECTION,
            origin: { kind: "user" },
            createdBy: "user",
            creationSource: "web",
            dispatchMode: { type: "start_immediately" },
          });
          yield* waitForIdle(carryThreadId);
          yield* worker.drain();

          // /compact switching to Codex tries native injection, which declines and defers to next turn.
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("compact-declined:compact"),
            threadId: carryThreadId,
            messageId: MessageId.make("compact-declined:compact"),
            text: "/compact",
            attachments: [],
            modelSelection: CODEX_MODEL_SELECTION,
            origin: { kind: "user" },
            createdBy: "user",
            creationSource: "web",
            dispatchMode: { type: "start_immediately" },
            contextCarry: { mode: "summary" },
          });
          yield* waitForIdle(carryThreadId);
          yield* worker.drain();

          const afterCompact = yield* orchestrator.getThreadProjection(carryThreadId);
          const compactRun = latestRunOf(afterCompact);
          assert.equal(compactRun.status, "completed");
          const compactRow = afterCompact.turnItems.find(
            (item) => item.type === "handoff" && item.runId === compactRun.id,
          );
          assert.equal(compactRow?.status, "completed");
          assert.isNotNull(compactRow?.completedAt);
          assert.isUndefined(compactRow?.type === "handoff" ? compactRow.carry : undefined);
          const [switchRecord] = afterCompact.contextHandoffs.filter(
            (handoff) => handoff.history?.carry !== undefined,
          );
          assert.isUndefined(switchRecord?.delivery);

          // Next normal send on Codex (web/mobile clears the composer choice and sends default whole)
          // preserves the deferred summary carry stored on the pending switch record.
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("compact-declined:followup"),
            threadId: carryThreadId,
            messageId: MessageId.make("compact-declined:followup"),
            text: "Follow up after compact",
            attachments: [],
            modelSelection: CODEX_MODEL_SELECTION,
            origin: { kind: "user" },
            createdBy: "user",
            creationSource: "web",
            dispatchMode: { type: "start_immediately" },
            contextCarry: { mode: "whole" },
          });
          yield* waitForIdle(carryThreadId);
          yield* worker.drain();

          const codexTurns = (yield* Ref.get(capturedTurns)).filter(
            (turn) => turn.driver === CODEX_DRIVER,
          );
          assert.lengthOf(codexTurns, 2);
          assert.include(codexTurns[1]!.text, quotedText(summaryMarkdown));
          const afterFollowup = yield* orchestrator.getThreadProjection(carryThreadId);
          const followupRun = latestRunOf(afterFollowup);
          const followupRow = afterFollowup.turnItems.find(
            (item) => item.type === "handoff" && item.runId === followupRun.id,
          );
          assert.equal(followupRow?.status, "completed");
          assert.isAbove(
            followupRow?.type === "handoff" ? (followupRow.carry?.estimatedTokens ?? 0) : 0,
            0,
          );
        }).pipe(
          Effect.provide(
            ProviderReplayHarness.layerWithRegistry(
              {
                name: "context-carry-compact-declined-inject",
                runtimePolicyOverride: {
                  cwd,
                  approvalPolicy: "never",
                  sandboxPolicy: { type: "readOnly" },
                },
              },
              layerRegistry,
              { textGenerationLayer },
            ),
          ),
        );
      }),
  );

  it.live(
    "defers summary handoff across /goal without showing a delivered carry until the next turn",
    () =>
      Effect.gen(function* () {
        const cwd = yield* checkpointWorkspace("context-carry-goal-deferred");
        const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const summaryCalls = yield* Ref.make(0);
        const summaryMarkdown = "## Summary\n\n- Keep carry pending across deferred /goal.";
        const textGenerationLayer = Layer.mock(TextGeneration.TextGeneration)({
          generateNativeHandoffSummary: () =>
            Ref.update(summaryCalls, (count) => count + 1).pipe(
              Effect.as({ summary: summaryMarkdown }),
            ),
        });
        const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
          makeTestAdapter({
            instanceId: CODEX_MODEL_SELECTION.instanceId,
            driver: CODEX_DRIVER,
            capabilities: CodexProviderCapabilitiesV2,
            modelSelection: CODEX_MODEL_SELECTION,
            responseByRunOrdinal: { 1: "Initial Codex answer" },
            capturedTurns,
          }),
          makeTestAdapter({
            instanceId: CLAUDE_MODEL_SELECTION.instanceId,
            driver: CLAUDE_DRIVER,
            capabilities: ClaudeProviderCapabilitiesV2,
            modelSelection: CLAUDE_MODEL_SELECTION,
            responseByRunOrdinal: { 2: "Goal accepted", 3: "Follow up answer" },
            capturedTurns,
          }),
        ]);
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make("goal-deferred:create"),
            threadId: carryThreadId,
            projectId,
            title: "Deferred summary on /goal",
            modelSelection: CODEX_MODEL_SELECTION,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            createdBy: "user",
            creationSource: "web",
          });
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("goal-deferred:first"),
            threadId: carryThreadId,
            messageId: MessageId.make("goal-deferred:first"),
            text: "First Codex turn",
            attachments: [],
            modelSelection: CODEX_MODEL_SELECTION,
            origin: { kind: "user" },
            createdBy: "user",
            creationSource: "web",
            dispatchMode: { type: "start_immediately" },
          });
          yield* waitForIdle(carryThreadId);
          yield* worker.drain();

          // /goal switching to Claude (no native injection) defers inline context without summarizing.
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("goal-deferred:goal"),
            threadId: carryThreadId,
            messageId: MessageId.make("goal-deferred:goal"),
            text: "/goal all tests pass",
            attachments: [],
            modelSelection: CLAUDE_MODEL_SELECTION,
            origin: { kind: "user" },
            createdBy: "user",
            creationSource: "web",
            dispatchMode: { type: "start_immediately" },
            contextCarry: { mode: "summary" },
          });
          yield* waitForIdle(carryThreadId);
          yield* worker.drain();

          assert.equal(yield* Ref.get(summaryCalls), 0);
          const afterGoal = yield* orchestrator.getThreadProjection(carryThreadId);
          const goalRun = latestRunOf(afterGoal);
          assert.equal(goalRun.status, "completed");
          const goalRow = afterGoal.turnItems.find(
            (item) => item.type === "handoff" && item.runId === goalRun.id,
          );
          assert.equal(goalRow?.status, "completed");
          assert.isNotNull(goalRow?.completedAt);
          assert.isUndefined(goalRow?.type === "handoff" ? goalRow.carry : undefined);
          const [switchRecord] = afterGoal.contextHandoffs.filter(
            (handoff) => handoff.history?.carry !== undefined,
          );
          assert.isUndefined(switchRecord?.delivery);

          // Next normal send on Claude omits contextCarry and still delivers the deferred summary.
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("goal-deferred:followup"),
            threadId: carryThreadId,
            messageId: MessageId.make("goal-deferred:followup"),
            text: "Follow up after goal",
            attachments: [],
            modelSelection: CLAUDE_MODEL_SELECTION,
            origin: { kind: "user" },
            createdBy: "user",
            creationSource: "web",
            dispatchMode: { type: "start_immediately" },
          });
          yield* waitForIdle(carryThreadId);
          yield* worker.drain();

          assert.equal(yield* Ref.get(summaryCalls), 1);
          const claudeTurns = (yield* Ref.get(capturedTurns)).filter(
            (turn) => turn.driver === CLAUDE_DRIVER,
          );
          assert.lengthOf(claudeTurns, 2);
          assert.equal(claudeTurns[0]!.text, "/goal all tests pass");
          assert.include(claudeTurns[1]!.text, quotedText(summaryMarkdown));
          const afterFollowup = yield* orchestrator.getThreadProjection(carryThreadId);
          const followupRun = latestRunOf(afterFollowup);
          const followupRow = afterFollowup.turnItems.find(
            (item) => item.type === "handoff" && item.runId === followupRun.id,
          );
          assert.equal(followupRow?.status, "completed");
          assert.equal(
            followupRow?.type === "handoff" ? followupRow.carry?.mode : undefined,
            "summary",
          );
          assert.isAbove(
            followupRow?.type === "handoff" ? (followupRow.carry?.estimatedTokens ?? 0) : 0,
            0,
          );
        }).pipe(
          Effect.provide(
            ProviderReplayHarness.layerWithRegistry(
              {
                name: "context-carry-goal-deferred",
                runtimePolicyOverride: {
                  cwd,
                  approvalPolicy: "never",
                  sandboxPolicy: { type: "readOnly" },
                },
              },
              layerRegistry,
              { textGenerationLayer },
            ),
          ),
        );
      }),
  );

  it.live(
    "preserves summary contextCarry when a send changes both provider and access level on a running interrupt-and-restart turn",
    () =>
      Effect.gen(function* () {
        const cwd = yield* checkpointWorkspace("context-carry-restart-runtime-mode");
        const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const summaryCalls = yield* Ref.make(0);
        const started = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const summaryMarkdown =
          "## Restart Handoff Summary\n\n- Carry only the summary across a provider + access-level restart.";
        const textGenerationLayer = Layer.mock(TextGeneration.TextGeneration)({
          generateNativeHandoffSummary: () =>
            Ref.update(summaryCalls, (count) => count + 1).pipe(
              Effect.as({ summary: summaryMarkdown }),
            ),
          generateMessageSummary: () =>
            Ref.update(summaryCalls, (count) => count + 1).pipe(
              Effect.as({ summary: summaryMarkdown }),
            ),
        });
        const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
          makeTestAdapter({
            instanceId: CODEX_MODEL_SELECTION.instanceId,
            driver: CODEX_DRIVER,
            capabilities: CodexProviderCapabilitiesV2,
            modelSelection: CODEX_MODEL_SELECTION,
            responseByRunOrdinal: {
              1: "VERBATIM-HISTORY-SECRET-TOKEN",
              2: "Interrupted Codex turn",
            },
            capturedTurns,
            holdRunOrdinal: 2,
            holdFirstTurn: started,
            releaseFirstTurn: release,
            heldRunningToolCall: {
              id: TurnItemId.make("item:restart-carry-tool"),
              toolName: "shell",
            },
          }),
          makeTestAdapter({
            instanceId: CLAUDE_MODEL_SELECTION.instanceId,
            driver: CLAUDE_DRIVER,
            capabilities: ClaudeProviderCapabilitiesV2,
            modelSelection: CLAUDE_MODEL_SELECTION,
            responseByRunOrdinal: { 2: "Claude summary answer" },
            capturedTurns,
          }),
        ]);
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make("restart-carry:create"),
            threadId: carryThreadId,
            projectId,
            title: "Restart with summary carry and access downgrade",
            modelSelection: CODEX_MODEL_SELECTION,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            createdBy: "user",
            creationSource: "web",
          });
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("restart-carry:first"),
            threadId: carryThreadId,
            messageId: MessageId.make("restart-carry:first"),
            text: "First Codex turn",
            attachments: [],
            modelSelection: CODEX_MODEL_SELECTION,
            origin: { kind: "user" },
            createdBy: "user",
            creationSource: "web",
            dispatchMode: { type: "start_immediately" },
          });
          yield* waitForIdle(carryThreadId);
          yield* worker.drain();

          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("restart-carry:second"),
            threadId: carryThreadId,
            messageId: MessageId.make("restart-carry:second"),
            text: "Running Codex work",
            attachments: [],
            modelSelection: CODEX_MODEL_SELECTION,
            origin: { kind: "user" },
            createdBy: "user",
            creationSource: "web",
            dispatchMode: { type: "start_immediately" },
          });
          yield* Deferred.await(started);
          // Wait until the running provider-turn event is projected before sending the restart.
          const runningWait = yield* orchestrator.streamDomainEvents.pipe(
            Stream.filter(
              (event) =>
                event.type === "provider-turn.updated" && event.payload.status === "running",
            ),
            Stream.take(1),
            Stream.runDrain,
            Effect.forkScoped,
          );
          const beforeRestart = yield* orchestrator.getThreadProjection(carryThreadId);
          if (
            !beforeRestart.providerTurns.some(
              (turn) => turn.ordinal === 2 && turn.status === "running",
            )
          ) {
            yield* Fiber.join(runningWait);
          }

          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("restart-carry:switch"),
            threadId: carryThreadId,
            messageId: MessageId.make("restart-carry:switch"),
            text: "Switch to Claude with summary carry",
            attachments: [],
            modelSelection: CLAUDE_MODEL_SELECTION,
            runtimeMode: "approval-required",
            expectedRuntimeMode: "full-access",
            contextCarry: { mode: "summary" },
            deliveryIntent: "auto",
            origin: { kind: "user" },
            createdBy: "user",
            creationSource: "web",
            dispatchMode: { type: "start_immediately" },
          });
          yield* Deferred.succeed(release, undefined);
          yield* waitForIdle(carryThreadId);
          yield* worker.drain();

          const after = yield* orchestrator.getThreadProjection(carryThreadId);
          assert.equal(after.thread.runtimeMode, "approval-required");
          assert.equal(after.thread.providerInstanceId, CLAUDE_MODEL_SELECTION.instanceId);
          const restarted = latestRunOf(after);
          assert.equal(restarted.status, "completed");
          assert.deepEqual(restarted.contextCarry, { mode: "summary" });
          const [switchRecord] = after.contextHandoffs.filter(
            (handoff) => handoff.targetRunId === restarted.id,
          );
          assert.deepEqual(switchRecord?.history?.carry, { mode: "summary" });
          assert.equal(yield* Ref.get(summaryCalls), 1);

          const claudeTurns = (yield* Ref.get(capturedTurns)).filter(
            (turn) => turn.driver === CLAUDE_DRIVER,
          );
          assert.lengthOf(claudeTurns, 1);
          assert.equal(claudeTurns[0]!.runtimeMode, "approval-required");
          assert.include(claudeTurns[0]!.text, quotedText(summaryMarkdown));
          assert.include(claudeTurns[0]!.text, "Switch to Claude with summary carry");
          assert.notInclude(claudeTurns[0]!.text, "VERBATIM-HISTORY-SECRET-TOKEN");
        }).pipe(
          Effect.ensuring(Deferred.succeed(release, undefined)),
          Effect.provide(
            ProviderReplayHarness.layerWithRegistry(
              {
                name: "context-carry-restart-runtime-mode",
                runtimePolicyOverride: {
                  cwd,
                  approvalPolicy: "never",
                  sandboxPolicy: { type: "readOnly" },
                },
              },
              layerRegistry,
              { textGenerationLayer },
            ),
          ),
        );
      }),
  );

  it.live(
    "charges overlapping summary switch records once in native occupancy without forcing recovery",
    () =>
      Effect.gen(function* () {
        const cwd = yield* checkpointWorkspace("context-carry-overlapping-occupancy");
        const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const failCodexStartOnce = yield* Ref.make(true);
        const codexGeneration = yield* Ref.make(0);
        // ~9k-token summary: fits once inside a 32k window (16k usable after work reserve),
        // but double-counting (~18k) would exhaust budget and force a fresh-session recovery.
        const nineKTokenSummary = `## Summary\n\n${"s".repeat(26_000)}`;
        const textGenerationLayer = Layer.mock(TextGeneration.TextGeneration)({
          generateNativeHandoffSummary: () =>
            Effect.fail(
              new TextGenerationError({
                operation: "generateNativeHandoffSummary",
                detail: "force portable summary",
              }),
            ),
          generateMessageSummary: () => Effect.succeed({ summary: nineKTokenSummary }),
        });
        const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
          makeTestAdapter({
            instanceId: CLAUDE_MODEL_SELECTION.instanceId,
            driver: CLAUDE_DRIVER,
            capabilities: ClaudeProviderCapabilitiesV2,
            modelSelection: CLAUDE_MODEL_SELECTION,
            responseByRunOrdinal: {
              1: "Claude answer 1",
              3: "Claude answer 3",
              5: "Claude answer 5",
            },
            capturedTurns,
          }),
          makeTestAdapter({
            instanceId: CODEX_MODEL_SELECTION.instanceId,
            driver: CODEX_DRIVER,
            capabilities: CodexProviderCapabilitiesV2,
            modelSelection: CODEX_MODEL_SELECTION,
            responseByRunOrdinal: {},
            capturedTurns,
            failStartOnce: failCodexStartOnce,
            nativeThreadGeneration: codexGeneration,
            getModelContextWindow: () => 32_000,
          }),
        ]);
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const send = (
            key: string,
            modelSelection: ModelSelection,
            contextCarry?: OrchestrationV2ContextCarry,
          ) =>
            Effect.gen(function* () {
              yield* orchestrator.dispatch({
                type: "message.dispatch",
                commandId: CommandId.make(`overlap:${key}`),
                threadId: carryThreadId,
                messageId: MessageId.make(`overlap:${key}`),
                text: `Prompt ${key}`,
                attachments: [],
                modelSelection,
                origin: { kind: "user" },
                createdBy: "user",
                creationSource: "web",
                dispatchMode: { type: "start_immediately" },
                ...(contextCarry === undefined ? {} : { contextCarry }),
              });
              yield* waitForIdle(carryThreadId);
              yield* worker.drain();
            });
          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make("overlap:create"),
            threadId: carryThreadId,
            projectId,
            title: "Overlapping summary occupancy",
            modelSelection: CLAUDE_MODEL_SELECTION,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            createdBy: "user",
            creationSource: "web",
          });
          // Run 1 (Claude)
          yield* send("c1", CLAUDE_MODEL_SELECTION);
          // Run 2 (Codex switch #1, fails before start -> switch record #1 stays pending)
          yield* send("x1-fails", CODEX_MODEL_SELECTION, { mode: "summary" });
          // Run 3 (Claude again)
          yield* send("c2", CLAUDE_MODEL_SELECTION);
          // Run 4 (Codex switch #2, overlaps switch record #1 -> both settle together as one summary)
          yield* send("x2-delivers", CODEX_MODEL_SELECTION, { mode: "summary" });
          // Run 5 (small Claude turn)
          yield* send("c3", CLAUDE_MODEL_SELECTION);
          // Run 6 (follow-up delta back to Codex with NO native token telemetry)
          yield* send("x3-followup", CODEX_MODEL_SELECTION, { mode: "messages" });

          const codexTurns = (yield* Ref.get(capturedTurns)).filter(
            (turn) => turn.driver === CODEX_DRIVER,
          );
          assert.lengthOf(codexTurns, 2);
          // Single-counted ~9k summary leaves ~7k room, so Run 6 resumes the same Codex native thread.
          assert.equal(codexTurns[1]!.nativeThreadId, codexTurns[0]!.nativeThreadId);
          const projection = yield* orchestrator.getThreadProjection(carryThreadId);
          const followupRun = latestRunOf(projection);
          assert.isFalse(
            projection.turnItems.some(
              (item) =>
                item.runId === followupRun.id &&
                item.type === "handoff" &&
                item.title === "Recovered context",
            ),
          );
        }).pipe(
          Effect.provide(
            ProviderReplayHarness.layerWithRegistry(
              {
                name: "context-carry-overlapping-occupancy",
                runtimePolicyOverride: {
                  cwd,
                  approvalPolicy: "never",
                  sandboxPolicy: { type: "readOnly" },
                },
              },
              layerRegistry,
              { textGenerationLayer },
            ),
          ),
        );
      }),
  );
});

it.live("counts history delivered from a fork's source as occupying the receiving session", () =>
  Effect.gen(function* () {
    const cwd = yield* checkpointWorkspace("delivered-ancestor-occupancy");
    const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
    const child = ThreadId.make("delivered-ancestor-child");
    const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
      makeTestAdapter({
        instanceId: CODEX_MODEL_SELECTION.instanceId,
        driver: CODEX_DRIVER,
        capabilities: CodexProviderCapabilitiesV2,
        modelSelection: CODEX_MODEL_SELECTION,
        responseByRunOrdinal: {},
        responseByThreadId: { [threadId]: { 1: `ANCESTOR ${"a".repeat(60_000)}` } },
        capturedTurns,
      }),
      makeTestAdapter({
        instanceId: CLAUDE_MODEL_SELECTION.instanceId,
        driver: CLAUDE_DRIVER,
        capabilities: ClaudeProviderCapabilitiesV2,
        modelSelection: CLAUDE_MODEL_SELECTION,
        responseByRunOrdinal: {},
        capturedTurns,
        getModelContextWindow: () => 64_000,
      }),
    ]);
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const send = Effect.fn("DeliveredAncestorTest.send")(function* (
        target: ThreadId,
        prompt: string,
        modelSelection: ModelSelection,
      ) {
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`${target}:${prompt.slice(0, 40)}`),
          threadId: target,
          messageId: MessageId.make(`${target}:${prompt.slice(0, 40)}`),
          text: prompt,
          attachments: [],
          modelSelection,
          origin: { kind: "user" },
          createdBy: "user",
          creationSource: "web",
          dispatchMode: { type: "start_immediately" },
        });
        const settled = yield* waitForIdle(target);
        yield* worker.drain();
        assert.equal(settled.runs.at(-1)?.status, "completed");
        return (yield* Ref.get(capturedTurns)).at(-1)!;
      });
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("delivered-ancestor-create"),
        threadId,
        projectId,
        title: "Delivered ancestor",
        modelSelection: CODEX_MODEL_SELECTION,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      yield* send(threadId, "Source request", CODEX_MODEL_SELECTION);
      yield* orchestrator.dispatch({
        type: "thread.fork",
        commandId: CommandId.make("delivered-ancestor-fork"),
        sourceThreadId: threadId,
        targetThreadId: child,
        sourcePoint: {
          type: "run",
          runId: (yield* orchestrator.getThreadProjection(threadId)).runs[0]!.id,
        },
        createdBy: "user",
        creationSource: "web",
      });
      const forked = yield* send(child, "Start the child", CLAUDE_MODEL_SELECTION);
      assert.include(forked.text, "ANCESTOR ");
      yield* send(child, `BIG-REQUEST ${"x".repeat(84_000)}`, CODEX_MODEL_SELECTION);
      const returned = yield* send(child, "Return to the first model", CLAUDE_MODEL_SELECTION);
      assert.equal(returned.nativeThreadId, forked.nativeThreadId);
      // The source's 20k tokens already fill the session, so the large request no longer fits whole.
      assert.notInclude(returned.text, "x".repeat(84_000));
      assert.include(returned.text, "characters missing here]");
    }).pipe(
      Effect.provide(
        ProviderReplayHarness.layerWithRegistry(
          {
            name: "delivered-ancestor-occupancy",
            runtimePolicyOverride: {
              cwd,
              approvalPolicy: "never",
              sandboxPolicy: { type: "readOnly" },
            },
          },
          layerRegistry,
        ),
      ),
    );
  }),
);

describe("orchestration v2 provider switching", () => {
  it.live.each([
    "compact-native",
    "compact-legacy",
    "large-current-input",
    "screenshot-fallback",
    "screenshot-reported-capacity-native",
    "screenshot-option-change-retry-native",
    "screenshot-exhausted-target-native",
    "screenshot-exhausted-target-fallback",
    "screenshot-exhausted-target-estimate-native",
    "screenshot-exhausted-target-oversized-native",
    "screenshot-exhausted-target-tight-native",
    "screenshot-exhausted-target-background-native",
    "screenshot-exhausted-target-subagent-native",
    "prior-images-reasoning-change-replacement-small-native",
    "prior-images-reasoning-change-small-config-native",
    "prior-images-model-change-unknown-window-native",
    "imported-prior-images-fallback",
    "prior-images-telemetry-native",
    "prior-images-unsent-native",
    "prior-images-legacy-replacement-native",
    "delivery-write-failure",
  ] as const)("preserves handoffs through %s", (scenario) =>
    Effect.gen(function* () {
      const cwd = yield* checkpointWorkspace(`handoff-${scenario}`);
      const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const injectedHistory = yield* Ref.make<ReadonlyArray<unknown>>([]);
      const reasoningScenario = scenario.includes("reasoning-change");
      const turnUsageScenario = reasoningScenario || scenario.includes("turn-usage");
      const modelScenario =
        scenario.includes("model") || scenario.includes("option-change") || reasoningScenario;
      const failStartOnce = yield* Ref.make(false);
      const failResumeOnce = yield* Ref.make(false);
      const generation = yield* Ref.make(0);
      const pendingBackgroundWork = yield* Ref.make(false);
      const priorImages = scenario.includes("prior-images");
      const exhaustedTarget = scenario.includes("exhausted-target");
      const replaceNative = scenario.includes("replacement");
      const capacityScenario = modelScenario || scenario.includes("reported-capacity");
      const returning =
        scenario === "large-current-input" ||
        scenario.includes("-change-") ||
        priorImages ||
        exhaustedTarget;
      const targetSelection: ModelSelection = !modelScenario
        ? CLAUDE_MODEL_SELECTION
        : {
            ...CLAUDE_MODEL_SELECTION,
            ...(reasoningScenario
              ? { options: [{ id: "reasoningEffort", value: "low" }] }
              : scenario.includes("option-change")
                ? { options: [{ id: "contextWindow", value: "1m" }] }
                : { model: `${CLAUDE_MODEL_SELECTION.model}-large` }),
          };
      const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
        makeTestAdapter({
          instanceId: CODEX_MODEL_SELECTION.instanceId,
          driver: CODEX_DRIVER,
          capabilities: CodexProviderCapabilitiesV2,
          modelSelection: CODEX_MODEL_SELECTION,
          responseByRunOrdinal: { 1: "Original partial work" },
          capturedTurns,
        }),
        makeTestAdapter({
          instanceId: CLAUDE_MODEL_SELECTION.instanceId,
          driver: CLAUDE_DRIVER,
          capabilities: ClaudeProviderCapabilitiesV2,
          modelSelection: CLAUDE_MODEL_SELECTION,
          responseByRunOrdinal: scenario.includes("target-estimate")
            ? { 2: "x".repeat(64_000) }
            : {},
          capturedTurns,
          ...(scenario.includes("retry") || scenario.includes("unsent") ? { failStartOnce } : {}),
          ...(replaceNative ? { failResumeOnce, nativeThreadGeneration: generation } : {}),
          ...(exhaustedTarget ? { nativeThreadGeneration: generation } : {}),
          ...(scenario.includes("target-background") || scenario.includes("target-subagent")
            ? {
                pendingBackgroundWork,
                subagentOnlyBackgroundWork: scenario.includes("target-subagent"),
              }
            : {}),
          ...(scenario.includes("reported-capacity")
            ? { initialContextUsage: { usedTokens: 999_999, maxTokens: 1_000_000 } }
            : {}),
          ...(turnUsageScenario
            ? {
                canReuseContextUsage: canReuseCodexContextUsage,
                ...(scenario.includes("small-config")
                  ? {
                      readModelContextWindow: (selection: ModelSelection) =>
                        Effect.succeed(selection.options?.length ? 32_000 : 258_400),
                    }
                  : {}),
                tokenUsageByRunOrdinal: {
                  2: {
                    usedTokens: replaceNative ? 30_000 : 37_321,
                    maxTokens: replaceNative
                      ? scenario.includes("small")
                        ? 32_000
                        : 64_000
                      : 258_400,
                  },
                },
              }
            : modelScenario
              ? {
                  getModelContextWindow: (selection: ModelSelection) =>
                    scenario.includes("unknown-window")
                      ? undefined
                      : selection.model.endsWith("-large") ||
                          selection.options?.some(
                            (option) => option.id === "contextWindow" && option.value === "1m",
                          )
                        ? 1_000_000
                        : 32_000,
                }
              : scenario === "large-current-input" || priorImages || exhaustedTarget
                ? {
                    getModelContextWindow: () =>
                      scenario.includes("target-tight") ? 17_000 : 32_000,
                  }
                : {}),
          ...(scenario.endsWith("-native") || scenario === "large-current-input"
            ? { injectedHistory }
            : {}),
        }),
      ]);
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const eventSink = yield* EventSink.EventSinkV2;
        const screenshot: ChatAttachment = {
          type: "image",
          id: "screenshot",
          name: "screenshot.png",
          mimeType: "image/png",
          sizeBytes: 100_000,
        };
        const screenshots = Array.from(
          {
            length:
              scenario.includes("eight") || capacityScenario
                ? 8
                : scenario.includes("pair")
                  ? 2
                  : 1,
          },
          (_, index) => ({ ...screenshot, id: `screenshot-${index}` }),
        );
        const targetOrdinal = returning ? 4 : 2;
        const dispatch = (ordinal: number, text: string, selection: ModelSelection) =>
          orchestrator.dispatch({
            type: "message.dispatch",
            origin: { kind: "user" as const },
            commandId: CommandId.make(`regression:${ordinal}`),
            threadId,
            messageId: MessageId.make(`regression:${ordinal}`),
            createdBy: "user",
            creationSource: "web",
            text,
            attachments:
              turnUsageScenario && ordinal === 2
                ? Array.from({ length: 8 }, (_, index) => ({
                    ...screenshot,
                    id: `prior-${index}`,
                  }))
                : turnUsageScenario && ordinal >= targetOrdinal
                  ? [screenshot, { ...screenshot, id: "current-2" }]
                  : scenario.startsWith("screenshot") &&
                      ordinal >= targetOrdinal &&
                      (!exhaustedTarget || ordinal === targetOrdinal)
                    ? screenshots
                    : priorImages && ordinal === (scenario.startsWith("imported") ? 1 : 2)
                      ? [screenshot]
                      : [],
            modelSelection: selection,
            dispatchMode: { type: "start_immediately" },
          });
        const wait = (ordinal: number) =>
          orchestrator.streamStoredEvents.pipe(
            Stream.filter(
              ({ event }) =>
                event.type === "run.updated" &&
                event.payload.ordinal === ordinal &&
                (event.payload.status === "completed" || event.payload.status === "failed"),
            ),
            Stream.runHead,
            Effect.andThen(worker.drain()),
          );
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make("regression:create"),
          threadId,
          projectId,
          createdBy: "user",
          creationSource: "web",
          title: "Handoff regression",
          modelSelection: CODEX_MODEL_SELECTION,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
        });
        yield* dispatch(1, "Original request with constraints", CODEX_MODEL_SELECTION);
        yield* wait(1);
        const write = eventSink.write;
        const spy =
          scenario === "delivery-write-failure"
            ? vi.spyOn(eventSink, "write").mockImplementation((input) =>
                input.events.some(
                  (event) =>
                    event.type === "context-handoff.updated" &&
                    event.payload.delivery?.status === "inline",
                )
                  ? Effect.fail(
                      new EventSink.EventSinkWriteError({
                        eventCount: input.events.length,
                        cause: "bookkeeping unavailable",
                      }),
                    )
                  : write(input),
              )
            : undefined;
        yield* Effect.addFinalizer(() => Effect.sync(() => spy?.mockRestore()));
        const current = scenario.startsWith("compact")
          ? "/compact"
          : scenario.includes("target-oversized")
            ? "x".repeat(40_000)
            : capacityScenario && !turnUsageScenario
              ? "x".repeat(70_000)
              : scenario === "large-current-input"
                ? "x".repeat(9_000)
                : "Continue work";
        if (returning) {
          if (scenario.includes("unsent")) yield* Ref.set(failStartOnce, true);
          yield* dispatch(
            2,
            turnUsageScenario
              ? "x".repeat(27_460)
              : scenario.includes("target-estimate")
                ? "x".repeat(12_000)
                : "Establish target",
            CLAUDE_MODEL_SELECTION,
          );
          yield* wait(2);
          if (exhaustedTarget) {
            assert.equal(
              (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1)?.status,
              "completed",
            );
          }
          if (exhaustedTarget && !scenario.includes("target-estimate")) {
            const target = (yield* orchestrator.getThreadProjection(threadId)).providerThreads.find(
              (thread) => thread.providerInstanceId === CLAUDE_MODEL_SELECTION.instanceId,
            )!;
            yield* eventSink.write({
              events: [
                {
                  id: EventId.make("exhausted-target-usage"),
                  type: "provider-thread.updated",
                  threadId,
                  occurredAt: yield* DateTime.now,
                  payload: { ...target, contextUsage: { usedTokens: 30_000, maxTokens: 32_000 } },
                },
              ],
            });
          }
          if (modelScenario && !turnUsageScenario) {
            const target = (yield* orchestrator.getThreadProjection(threadId)).providerThreads.find(
              (thread) => thread.providerInstanceId === CLAUDE_MODEL_SELECTION.instanceId,
            )!;
            yield* eventSink.write({
              events: [
                {
                  id: EventId.make("old-model-usage"),
                  type: "provider-thread.updated",
                  threadId,
                  occurredAt: yield* DateTime.now,
                  payload: {
                    ...target,
                    contextUsage: {
                      usedTokens: 30_000,
                      maxTokens: 32_000,
                      autoCompactThreshold: 31_000,
                    },
                  },
                },
              ],
            });
          }
          if (scenario.includes("legacy-replacement")) {
            const existing = yield* orchestrator.getThreadProjection(threadId);
            yield* eventSink.write({
              events: existing.attempts.map(
                ({ nativeThreadId: _nativeThreadId, ...legacy }, index) => ({
                  id: EventId.make(`legacy-attempt:${index}`),
                  type: "run-attempt.updated" as const,
                  threadId,
                  occurredAt: existing.thread.createdAt,
                  payload: legacy,
                }),
              ),
            });
          }
          if (scenario.includes("telemetry")) {
            const target = (yield* orchestrator.getThreadProjection(threadId)).providerThreads.find(
              (thread) => thread.providerInstanceId === CLAUDE_MODEL_SELECTION.instanceId,
            )!;
            yield* eventSink.write({
              events: [
                {
                  id: EventId.make("compacted-context-usage"),
                  type: "provider-thread.updated",
                  threadId,
                  occurredAt: yield* DateTime.now,
                  payload: { ...target, contextUsage: { usedTokens: 100, maxTokens: 32_000 } },
                },
              ],
            });
          }
          yield* dispatch(
            3,
            priorImages && !replaceNative
              ? "New source constraint " + "q".repeat(9_000)
              : "New source constraint",
            CODEX_MODEL_SELECTION,
          );
          yield* wait(3);
        }
        if (replaceNative) {
          // Switching back to Codex already released Claude's session.
          yield* Ref.set(failResumeOnce, true);
        }
        if (scenario.includes("retry")) yield* Ref.set(failStartOnce, true);
        if (scenario.includes("target-background") || scenario.includes("target-subagent"))
          yield* Ref.set(pendingBackgroundWork, true);
        yield* dispatch(targetOrdinal, current, targetSelection);
        yield* wait(targetOrdinal);
        if (scenario.includes("retry")) {
          const failed = yield* orchestrator.getThreadProjection(threadId);
          assert.equal(failed.runs.at(-1)?.status, "failed");
          const failedUsage = failed.providerThreads.find(
            (thread) => thread.providerInstanceId === CLAUDE_MODEL_SELECTION.instanceId,
          )!.contextUsage;
          if (reasoningScenario || scenario.includes("turn-usage")) {
            assert.deepEqual(failedUsage, { usedTokens: 37_321, maxTokens: 258_400 });
          } else {
            assert.deepEqual(failedUsage, { usedTokens: 30_000, maxTokens: 1_000_000 });
          }
          if (reasoningScenario) {
            const target = failed.providerThreads.find(
              (thread) => thread.providerInstanceId === CLAUDE_MODEL_SELECTION.instanceId,
            )!;
            yield* orchestrator.dispatch({
              type: "provider-session.detach",
              commandId: CommandId.make("detach-before-reasoning-retry"),
              threadId,
              providerSessionId: target.providerSessionId!,
            });
            yield* worker.drain();
          }
          yield* dispatch(targetOrdinal + 1, current, targetSelection);
          yield* wait(targetOrdinal + 1);
        }
        if (scenario.includes("small-config") || scenario.includes("unknown-window")) {
          const bounded = yield* orchestrator.getThreadProjection(threadId);
          assert.equal(bounded.runs.at(-1)?.status, "failed");
          assert.equal((yield* Ref.get(capturedTurns)).at(-1)?.driver, CODEX_DRIVER);
          if (scenario.includes("unknown-window")) {
            const target = bounded.providerThreads.find(
              (thread) => thread.providerInstanceId === CLAUDE_MODEL_SELECTION.instanceId,
            );
            assert.deepEqual(target?.contextUsage, { usedTokens: 30_000 });
          }
          return;
        }
        if (reasoningScenario && replaceNative) {
          const replaced = yield* orchestrator.getThreadProjection(threadId);
          assert.equal(
            replaced.runs.at(-1)?.status,
            scenario.includes("small") ? "failed" : "completed",
          );
          const target = replaced.providerThreads.find(
            (thread) => thread.providerInstanceId === CLAUDE_MODEL_SELECTION.instanceId,
          )!;
          assert.isNull(target.contextUsage);
          assert.equal(yield* Ref.get(generation), 2);
          assert.equal(
            (yield* Ref.get(capturedTurns)).at(-1)!.driver,
            scenario.includes("small") ? CODEX_DRIVER : CLAUDE_DRIVER,
          );
          return;
        }
        if (replaceNative) {
          if (scenario.includes("legacy-replacement")) {
            const recovered = yield* orchestrator.getThreadProjection(threadId);
            const handoff = recovered.contextHandoffs.at(-1)!;
            const { history: _history, ...legacyHandoff } = handoff;
            yield* eventSink.write({
              events: [
                {
                  id: EventId.make("legacy-replacement-handoff"),
                  type: "context-handoff.updated",
                  threadId,
                  occurredAt: yield* DateTime.now,
                  payload: {
                    ...legacyHandoff,
                    delivery: {
                      nativeThreadId: handoff.delivery!.nativeThreadId,
                      status: handoff.delivery!.status,
                      itemIds: [],
                    },
                  },
                },
              ],
            });
          }
          yield* dispatch(
            targetOrdinal + 1,
            "Continue after native replacement",
            CLAUDE_MODEL_SELECTION,
          );
          yield* wait(targetOrdinal + 1);
          yield* dispatch(
            targetOrdinal + 2,
            "Another source constraint " + "q".repeat(9_000),
            CODEX_MODEL_SELECTION,
          );
          yield* wait(targetOrdinal + 2);
          yield* dispatch(targetOrdinal + 3, current, CLAUDE_MODEL_SELECTION);
          yield* wait(targetOrdinal + 3);
        }
        const projection = yield* orchestrator.getThreadProjection(threadId);
        if (
          scenario.includes("target-oversized") ||
          scenario.includes("target-tight") ||
          scenario.includes("target-background") ||
          scenario.includes("target-subagent")
        ) {
          assert.equal(projection.runs.at(-1)?.status, "failed");
          assert.equal(yield* Ref.get(generation), 1);
          assert.equal(projection.messages.at(-1)!.text, current);
          assert.deepEqual(projection.messages.at(-1)!.attachments, screenshots);
          if (scenario.includes("target-background") || scenario.includes("target-subagent")) {
            assert.isTrue(yield* Ref.get(pendingBackgroundWork));
            const failure = projection.turnItems.findLast((item) => item.type === "error");
            assert.equal(
              failure?.type === "error" ? failure.failure.message : null,
              "The target provider still has background work running. Wait for it to finish or stop it before retrying the handoff.",
            );
          }
          return;
        }
        assert.equal(projection.runs.at(-1)?.status, "completed");
        if (exhaustedTarget) {
          assert.equal(yield* Ref.get(generation), 2);
          const turns = (yield* Ref.get(capturedTurns)).filter(
            (turn) => turn.driver === CLAUDE_DRIVER,
          );
          assert.notEqual(turns[0]!.nativeThreadId, turns[1]!.nativeThreadId);
          const latestRun = projection.runs.at(-1)!;
          assert.equal(
            projection.attempts.find((attempt) => attempt.id === latestRun.activeAttemptId)!
              .nativeThreadId,
            turns[1]!.nativeThreadId,
          );
          const context = scenario.endsWith("-native")
            ? yield* encodeJson(yield* Ref.get(injectedHistory))
            : turns[1]!.text;
          assert.include(context, "Original request with constraints");
          assert.include(context, "Original partial work");
          assert.include(context, "New source constraint");
          assert.include(turns[1]!.text, current);
          assert.deepEqual(turns[1]!.attachments, screenshots);
          const historyBeforeFollowup = yield* Ref.get(injectedHistory);
          yield* dispatch(5, "Continue after automatic recovery", CLAUDE_MODEL_SELECTION);
          yield* wait(5);
          assert.equal(
            (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1)?.status,
            "completed",
          );
          assert.equal(yield* Ref.get(generation), 2);
          assert.equal(
            (yield* Ref.get(capturedTurns)).at(-1)!.text,
            "Continue after automatic recovery",
          );
          assert.deepEqual(yield* Ref.get(injectedHistory), historyBeforeFollowup);
          if (scenario.includes("target-estimate")) {
            yield* dispatch(6, "Another source turn", CODEX_MODEL_SELECTION);
            yield* wait(6);
            yield* dispatch(7, "Return after recovery", CLAUDE_MODEL_SELECTION);
            yield* wait(7);
            assert.equal(
              (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1)?.status,
              "completed",
            );
            assert.equal(yield* Ref.get(generation), 2);
          }
          return;
        }
        if (priorImages) {
          const handoff = projection.contextHandoffs.at(-1)!;
          const context = scenario.endsWith("-native")
            ? yield* encodeJson(yield* Ref.get(injectedHistory))
            : (yield* Ref.get(capturedTurns)).at(-1)!.text;
          const shouldFit =
            turnUsageScenario ||
            scenario.startsWith("imported") ||
            scenario.includes("telemetry") ||
            scenario.includes("unsent") ||
            replaceNative;
          const sourceText =
            `${replaceNative ? "Another" : "New"} source constraint ` + "q".repeat(9_000);
          const sourceItem = projection.turnItems.find(
            (item) => item.type === "user_message" && item.text === sourceText,
          )!;
          assert.isDefined(sourceItem);
          if (shouldFit) {
            assert.include(context, sourceText);
            assert.include(
              projection.contextHandoffs
                .filter(
                  (record) =>
                    record.targetRunId ===
                    (scenario.includes("retry")
                      ? projection.runs.find((run) => run.ordinal === targetOrdinal)!.id
                      : projection.runs.at(-1)!.id),
                )
                .flatMap(deliveredItemIds),
              sourceItem.id,
            );
          } else {
            assert.notInclude(context, "q".repeat(9_000));
            assert.isAbove(handoff.delivery!.omittedItemIds!.length, 0);
          }
          const latestRun = projection.runs.at(-1)!;
          const latestAttempt = projection.attempts.find(
            (attempt) => attempt.id === latestRun.activeAttemptId,
          )!;
          const target = projection.providerThreads.find(
            (thread) => thread.id === latestAttempt.providerThreadId,
          )!;
          assert.equal(latestAttempt.nativeThreadId, target.nativeThreadRef!.nativeId);
          if (turnUsageScenario) {
            if (replaceNative) assert.isNull(target.contextUsage);
            else assert.deepEqual(target.contextUsage, { usedTokens: 37_321, maxTokens: 258_400 });
            assert.lengthOf((yield* Ref.get(capturedTurns)).at(-1)!.attachments, 2);
          }
          if (replaceNative) assert.equal(yield* Ref.get(generation), 2);
          return;
        }
        const handoff = projection.contextHandoffs.at(-1)!;
        if (scenario.startsWith("screenshot")) {
          assert.deepEqual((yield* Ref.get(capturedTurns)).at(-1)!.attachments, screenshots);
        }
        if (scenario === "compact-legacy") {
          const { history: _history, ...legacyHandoff } = handoff;
          yield* eventSink.write({
            events: [
              {
                id: EventId.make("legacy-handoff-shape"),
                type: "context-handoff.updated",
                threadId,
                runId: handoff.targetRunId,
                occurredAt: yield* DateTime.now,
                // Records from before history was structured carried only this summary.
                payload: {
                  ...legacyHandoff,
                  summaryText: "User: Original request with constraints",
                },
              },
            ],
          });
          assert.isUndefined(handoff.delivery);
          yield* dispatch(3, "Continue after compact", CLAUDE_MODEL_SELECTION);
          yield* wait(3);
          assert.include(
            (yield* Ref.get(capturedTurns)).at(-1)!.text,
            "Original request with constraints",
          );
          assert.equal(
            (yield* orchestrator.getThreadProjection(threadId)).contextHandoffs.at(-1)?.delivery
              ?.status,
            "inline",
          );
        } else if (
          scenario === "delivery-write-failure" ||
          (scenario.startsWith("screenshot") && scenario.endsWith("fallback"))
        ) {
          assert.equal(
            handoff.delivery?.status,
            scenario.startsWith("screenshot") ? "inline" : "pending",
          );
          assert.include(
            (yield* Ref.get(capturedTurns)).at(-1)!.text,
            "Original request with constraints",
          );
        } else {
          assert.equal(handoff.delivery?.status, "injected");
          assert.equal((yield* Ref.get(capturedTurns)).at(-1)!.text, current);
          assert.include(
            yield* encodeJson(yield* Ref.get(injectedHistory)),
            "Original request with constraints",
          );
        }
      }).pipe(
        Effect.provide(
          ProviderReplayHarness.layerWithRegistry(
            {
              name: `handoff-${scenario}`,
              runtimePolicyOverride: {
                cwd,
                approvalPolicy: "never",
                sandboxPolicy: { type: "readOnly" },
              },
            },
            layerRegistry,
          ),
        ),
      );
    }),
  );
  it.live.each([
    "turn-start",
    "injection",
    "large-missed-request",
    "exhausted-target-retry",
  ] as const)(
    "recovers %s failure without duplicating history in the same native thread",
    (failure) =>
      Effect.gen(function* () {
        const cwd = yield* checkpointWorkspace(`handoff-retry-${failure}`);
        const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const injectedHistory = yield* Ref.make<ReadonlyArray<unknown>>([]);
        const failOnce = yield* Ref.make(true);
        const generation = yield* Ref.make(0);
        const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
          makeTestAdapter({
            instanceId: CODEX_MODEL_SELECTION.instanceId,
            driver: CODEX_DRIVER,
            capabilities: CodexProviderCapabilitiesV2,
            modelSelection: CODEX_MODEL_SELECTION,
            responseByRunOrdinal: { 1: "Original partial work" },
            capturedTurns,
          }),
          makeTestAdapter({
            instanceId: CLAUDE_MODEL_SELECTION.instanceId,
            driver: CLAUDE_DRIVER,
            capabilities: ClaudeProviderCapabilitiesV2,
            modelSelection: CLAUDE_MODEL_SELECTION,
            responseByRunOrdinal: {},
            capturedTurns,
            injectedHistory,
            nativeThreadGeneration: generation,
            getModelContextWindow: () => 32_000,
            ...(failure !== "injection"
              ? { failStartOnce: failOnce }
              : { failInjectionOnce: failOnce }),
          }),
        ]);
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const dispatch = (ordinal: number, text: string, selection: ModelSelection) =>
            orchestrator.dispatch({
              type: "message.dispatch",
              origin: { kind: "user" as const },
              commandId: CommandId.make(`retry:${ordinal}`),
              threadId,
              messageId: MessageId.make(`retry:${ordinal}`),
              createdBy: "user",
              creationSource: "web",
              text,
              attachments: [],
              modelSelection: selection,
              dispatchMode: { type: "start_immediately" },
            });
          const wait = (ordinal: number, status: "failed" | "completed") =>
            orchestrator.streamStoredEvents.pipe(
              Stream.filter(
                ({ event }) =>
                  event.type === "run.updated" &&
                  event.payload.ordinal === ordinal &&
                  (event.payload.status === "completed" || event.payload.status === "failed"),
              ),
              Stream.runHead,
              Effect.andThen(worker.drain()),
              Effect.andThen(
                Effect.gen(function* () {
                  assert.equal(
                    (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1)?.status,
                    status,
                  );
                }),
              ),
            );
          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make("retry:create"),
            threadId,
            projectId,
            createdBy: "user",
            creationSource: "web",
            title: "Handoff retry",
            modelSelection: CODEX_MODEL_SELECTION,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
          });
          yield* dispatch(1, "Original request with constraints", CODEX_MODEL_SELECTION);
          yield* wait(1, "completed");
          yield* dispatch(
            2,
            failure === "large-missed-request" ? "x".repeat(40_000) : "First target request",
            CLAUDE_MODEL_SELECTION,
          );
          yield* wait(2, "failed");
          const failed = yield* orchestrator.getThreadProjection(threadId);
          const failedHandoff = failed.contextHandoffs.at(-1)!;
          assert.equal(
            failedHandoff.delivery?.status,
            failure !== "injection" ? "injected" : "pending",
          );
          const historyBeforeRetry = (yield* Ref.get(injectedHistory)).length;
          if (failure === "exhausted-target-retry") {
            const target = failed.providerThreads.find(
              (thread) => thread.providerInstanceId === CLAUDE_MODEL_SELECTION.instanceId,
            )!;
            yield* (yield* EventSink.EventSinkV2).write({
              events: [
                {
                  id: EventId.make("exhausted-retry-usage"),
                  type: "provider-thread.updated",
                  threadId,
                  occurredAt: yield* DateTime.now,
                  payload: { ...target, contextUsage: { usedTokens: 30_000, maxTokens: 32_000 } },
                },
              ],
            });
          }
          const retryText =
            failure === "large-missed-request" ? "y".repeat(10_000) : "Retry target request";
          yield* dispatch(3, retryText, CLAUDE_MODEL_SELECTION);
          yield* wait(3, "completed");
          const retried = yield* orchestrator.getThreadProjection(threadId);
          const lastTurn = (yield* Ref.get(capturedTurns)).at(-1)!;
          assert.equal(lastTurn.text, retryText);
          if (failure !== "injection" && failure !== "exhausted-target-retry") {
            const delta = yield* encodeJson(
              (yield* Ref.get(injectedHistory)).slice(historyBeforeRetry),
            );
            if (failure === "large-missed-request") {
              assert.include(delta, "characters missing here]");
              const missedRequest = retried.turnItems.find(
                (item) => item.type === "user_message" && item.text === "x".repeat(40_000),
              )!;
              const delivery = retried.contextHandoffs.at(-1)!.delivery!;
              assert.notInclude(delivery.omittedItemIds ?? [], missedRequest.id);
              assert.include(deliveredItemIds(retried.contextHandoffs.at(-1)!), missedRequest.id);
            } else assert.include(delta, "First target request");
            assert.notInclude(delta, "Original request with constraints");
            assert.notInclude(delta, "Original partial work");
            assert.equal(yield* Ref.get(generation), 1);
          } else {
            assert.equal(yield* Ref.get(generation), 2);
            assert.notEqual(
              retried.contextHandoffs.at(-1)?.delivery?.nativeThreadId,
              failedHandoff.delivery?.nativeThreadId,
            );
            const newHistory = yield* encodeJson(
              (yield* Ref.get(injectedHistory)).slice(historyBeforeRetry),
            );
            assert.include(newHistory, "Original request with constraints");
            assert.include(newHistory, "Original partial work");
            assert.notInclude(newHistory, "Retry target request");
          }
          const beforeFollowup = yield* Ref.get(injectedHistory);
          const followup = "z".repeat(6_000);
          yield* dispatch(4, followup, CLAUDE_MODEL_SELECTION);
          yield* wait(4, "completed");
          assert.equal((yield* Ref.get(capturedTurns)).at(-1)!.text, followup);
          assert.deepEqual(yield* Ref.get(injectedHistory), beforeFollowup);
          assert.equal(
            (yield* orchestrator.getThreadProjection(threadId)).contextHandoffs.length,
            retried.contextHandoffs.length,
          );
        }).pipe(
          Effect.provide(
            ProviderReplayHarness.layerWithRegistry(
              {
                name: `handoff-retry-${failure}`,
                runtimePolicyOverride: {
                  cwd,
                  approvalPolicy: "never",
                  sandboxPolicy: { type: "readOnly" },
                },
              },
              layerRegistry,
            ),
          ),
        );
      }),
  );

  it.live("keeps a native session whose stored prose is far below an unreported window", () =>
    Effect.gen(function* () {
      const cwd = yield* checkpointWorkspace("handoff-estimate-headroom");
      const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const generation = yield* Ref.make(0);
      // About 112 KB of ordinary English is about 25k tokens: a quarter of a 128k window.
      const prose = "The quick brown fox jumps over the lazy dog. ".repeat(2_500);
      const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
        makeTestAdapter({
          instanceId: CODEX_MODEL_SELECTION.instanceId,
          driver: CODEX_DRIVER,
          capabilities: CodexProviderCapabilitiesV2,
          modelSelection: CODEX_MODEL_SELECTION,
          responseByRunOrdinal: { 2: "Source work" },
          capturedTurns,
        }),
        // No window and no usage, like an ACP registry agent that sends no usage_update.
        makeTestAdapter({
          instanceId: CLAUDE_MODEL_SELECTION.instanceId,
          driver: CLAUDE_DRIVER,
          capabilities: ClaudeProviderCapabilitiesV2,
          modelSelection: CLAUDE_MODEL_SELECTION,
          responseByRunOrdinal: { 1: prose },
          capturedTurns,
          nativeThreadGeneration: generation,
        }),
      ]);
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const dispatch = (ordinal: number, text: string, selection: ModelSelection) =>
          orchestrator.dispatch({
            type: "message.dispatch",
            origin: { kind: "user" as const },
            commandId: CommandId.make(`headroom:${ordinal}`),
            threadId,
            messageId: MessageId.make(`headroom:${ordinal}`),
            createdBy: "user",
            creationSource: "web",
            text,
            attachments: [],
            modelSelection: selection,
            dispatchMode: { type: "start_immediately" },
          });
        const wait = (ordinal: number) =>
          orchestrator.streamStoredEvents.pipe(
            Stream.filter(
              ({ event }) =>
                event.type === "run.updated" &&
                event.payload.ordinal === ordinal &&
                (event.payload.status === "completed" || event.payload.status === "failed"),
            ),
            Stream.runHead,
            Effect.andThen(worker.drain()),
          );
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make("headroom:create"),
          threadId,
          projectId,
          createdBy: "user",
          creationSource: "web",
          title: "Handoff estimate headroom",
          modelSelection: CLAUDE_MODEL_SELECTION,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
        });
        yield* dispatch(1, "Write the long report", CLAUDE_MODEL_SELECTION);
        yield* wait(1);
        yield* dispatch(2, "Continue elsewhere", CODEX_MODEL_SELECTION);
        yield* wait(2);
        yield* dispatch(3, "Back to the first provider", CLAUDE_MODEL_SELECTION);
        yield* wait(3);
        assert.equal(
          (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1)?.status,
          "completed",
        );
        // A second generation means Weave discarded the native session as full.
        assert.equal(yield* Ref.get(generation), 1);
      }).pipe(
        Effect.provide(
          ProviderReplayHarness.layerWithRegistry(
            {
              name: "handoff-estimate-headroom",
              runtimePolicyOverride: {
                cwd,
                approvalPolicy: "never",
                sandboxPolicy: { type: "readOnly" },
              },
            },
            layerRegistry,
          ),
        ),
      );
    }),
  );

  it.live.each(["native", "legacy"] as const)(
    "starts a replacement native thread as new after the resume fallback with %s attempts",
    (attempts) =>
      Effect.gen(function* () {
        const cwd = yield* checkpointWorkspace("resume-fallback-native-turns");
        const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const failResumeOnce = yield* Ref.make(false);
        const generation = yield* Ref.make(0);
        const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
          makeTestAdapter({
            instanceId: CLAUDE_MODEL_SELECTION.instanceId,
            driver: CLAUDE_DRIVER,
            capabilities: ClaudeProviderCapabilitiesV2,
            modelSelection: CLAUDE_MODEL_SELECTION,
            responseByRunOrdinal: {},
            capturedTurns,
            failResumeOnce,
            nativeThreadGeneration: generation,
          }),
        ]);
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const runToCompletion = Effect.fn("runToCompletion")(function* (ordinal: number) {
            yield* orchestrator.dispatch({
              type: "message.dispatch",
              origin: { kind: "user" as const },
              commandId: CommandId.make(`resume-fallback:${ordinal}`),
              threadId,
              messageId: MessageId.make(`resume-fallback:${ordinal}`),
              createdBy: "user",
              creationSource: "web",
              text: `Request ${ordinal}`,
              attachments: [],
              modelSelection: CLAUDE_MODEL_SELECTION,
              dispatchMode: { type: "start_immediately" },
            });
            yield* orchestrator.streamStoredEvents.pipe(
              Stream.filter(
                ({ event }) =>
                  event.type === "run.updated" &&
                  event.payload.ordinal === ordinal &&
                  (event.payload.status === "completed" || event.payload.status === "failed"),
              ),
              Stream.runHead,
            );
            yield* worker.drain();
            assert.equal(
              (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1)?.status,
              "completed",
            );
          });
          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make("resume-fallback:create"),
            threadId,
            projectId,
            createdBy: "user",
            creationSource: "web",
            title: "Resume fallback",
            modelSelection: CLAUDE_MODEL_SELECTION,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
          });
          yield* runToCompletion(1);
          const providerThread = (yield* orchestrator.getThreadProjection(
            threadId,
          )).providerThreads.at(0);
          if (providerThread === undefined || providerThread.providerSessionId === null) {
            return yield* Effect.die("Expected a provider session after the first turn.");
          }
          yield* orchestrator.dispatch({
            type: "provider-session.detach",
            commandId: CommandId.make("resume-fallback:detach"),
            threadId,
            providerSessionId: providerThread.providerSessionId,
          });
          yield* worker.drain();
          if (attempts === "legacy") {
            const existing = yield* orchestrator.getThreadProjection(threadId);
            yield* (yield* EventSink.EventSinkV2).write({
              events: existing.attempts.map(
                ({ nativeThreadId: _nativeThreadId, ...legacy }, index) => ({
                  id: EventId.make(`resume-fallback-legacy-attempt:${index}`),
                  type: "run-attempt.updated" as const,
                  threadId,
                  occurredAt: existing.thread.createdAt,
                  payload: legacy,
                }),
              ),
            });
          }
          yield* Ref.set(failResumeOnce, true);
          yield* runToCompletion(2);
          yield* runToCompletion(3);

          const turns = yield* Ref.get(capturedTurns);
          assert.equal(turns.length, 3);
          assert.equal(yield* Ref.get(generation), 2);
          assert.notEqual(turns[1]?.nativeThreadId, turns[0]?.nativeThreadId);
          assert.isAbove(turns[1]?.providerTurnOrdinal ?? 0, 1);
          assert.isFalse(turns[1]?.nativeThreadHasTurns);
          assert.equal(turns[2]?.nativeThreadId, turns[1]?.nativeThreadId);
          assert.isTrue(turns[2]?.nativeThreadHasTurns);

          const projection = yield* orchestrator.getThreadProjection(threadId);
          const run2 = projection.runs[1]!;
          const handoff = projection.contextHandoffs.find(
            (candidate) => candidate.targetRunId === run2.id,
          );
          assert.deepEqual(
            projection.turnItems
              .filter((item) => item.runId === run2.id)
              .toSorted((left, right) => left.ordinal - right.ordinal)
              .slice(0, 2)
              .map((item) => (item.type === "handoff" ? item.contextHandoffId : item.type)),
            [handoff?.id, "user_message"],
          );
        }).pipe(
          Effect.provide(
            ProviderReplayHarness.layerWithRegistry(
              {
                name: "resume-fallback-native-turns",
                runtimePolicyOverride: {
                  cwd,
                  approvalPolicy: "never",
                  sandboxPolicy: { type: "readOnly" },
                },
              },
              layerRegistry,
            ),
          ),
        );
      }),
  );

  it.live.each(["an older handoff", "a missed request"] as const)(
    "keeps the latest turn when a resume fallback also delivers %s",
    (older) =>
      Effect.gen(function* () {
        // A run that fails before its provider turn starts is retried as a missed request.
        const missed = older === "a missed request";
        const name = `resume-fallback-handoff-order${missed ? "-missed" : ""}`;
        const cwd = yield* checkpointWorkspace(name);
        const failStartOnce = yield* Ref.make(false);
        const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const injectedHistory = yield* Ref.make<ReadonlyArray<unknown>>([]);
        const oldResult = `old result ${"o".repeat(2_500)}`;
        const latestResult = `latest result ${"l".repeat(2_500)}`;
        const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
          makeTestAdapter({
            instanceId: CLAUDE_MODEL_SELECTION.instanceId,
            driver: CLAUDE_DRIVER,
            capabilities: ClaudeProviderCapabilitiesV2,
            modelSelection: CLAUDE_MODEL_SELECTION,
            responseByRunOrdinal: { 1: oldResult, 3: latestResult },
            capturedTurns,
            injectedHistory,
            failResume: true,
            ...(missed ? { failStartOnce } : { failedRunOrdinals: new Set([2]) }),
            nativeThreadGeneration: yield* Ref.make(0),
          }),
        ]);
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const runAfterDetach = Effect.fn("runAfterDetach")(function* (
            ordinal: number,
            text: string,
          ) {
            const providerSessionId = (yield* orchestrator.getThreadProjection(threadId))
              .providerThreads[0]?.providerSessionId;
            if (providerSessionId != null) {
              yield* orchestrator.dispatch({
                type: "provider-session.detach",
                commandId: CommandId.make(`handoff-order:detach:${ordinal}`),
                threadId,
                providerSessionId,
              });
              yield* worker.drain();
            }
            yield* orchestrator.dispatch({
              type: "message.dispatch",
              origin: { kind: "user" as const },
              commandId: CommandId.make(`handoff-order:${ordinal}`),
              threadId,
              messageId: MessageId.make(`handoff-order:${ordinal}`),
              createdBy: "user",
              creationSource: "web",
              text,
              attachments: [],
              modelSelection: CLAUDE_MODEL_SELECTION,
              dispatchMode: { type: "start_immediately" },
            });
            yield* orchestrator.streamStoredEvents.pipe(
              Stream.filter(
                ({ event }) =>
                  event.type === "run.updated" &&
                  event.payload.ordinal === ordinal &&
                  (event.payload.status === "completed" || event.payload.status === "failed"),
              ),
              Stream.runHead,
            );
            yield* worker.drain();
          });
          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make("handoff-order:create"),
            threadId,
            projectId,
            createdBy: "user",
            creationSource: "web",
            title: "Resume fallback handoff order",
            modelSelection: CLAUDE_MODEL_SELECTION,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
          });
          yield* runAfterDetach(1, `Original brief ${"b".repeat(9_000)}`);
          yield* Ref.set(failStartOnce, missed);
          yield* runAfterDetach(2, missed ? `Request 2 ${"r".repeat(6_000)}` : "Request 2");
          yield* runAfterDetach(3, "Request 3");
          const historyBeforeRun4 = (yield* Ref.get(injectedHistory)).length;
          yield* runAfterDetach(4, "Request 4");

          const projection = yield* orchestrator.getThreadProjection(threadId);
          assert.deepEqual(
            projection.runs.map((run) => run.status),
            ["completed", "failed", "completed", "completed"],
          );
          const run4NativeThreadId = (yield* Ref.get(capturedTurns)).at(-1)?.nativeThreadId;
          assert.equal(
            projection.contextHandoffs.find(
              (handoff) => handoff.targetRunId === projection.runs[1]?.id,
            )?.delivery?.nativeThreadId,
            run4NativeThreadId,
          );
          const run4History = yield* encodeJson(
            (yield* Ref.get(injectedHistory)).slice(historyBeforeRun4),
          );
          assert.include(run4History, "Original brief");
          assert.include(run4History, latestResult);
        }).pipe(
          Effect.provide(
            ProviderReplayHarness.layerWithRegistry(
              {
                name,
                runtimePolicyOverride: {
                  cwd,
                  approvalPolicy: "never",
                  sandboxPolicy: { type: "readOnly" },
                },
              },
              layerRegistry,
            ),
          ),
        );
      }),
  );

  it.live.each([
    ["background work", new ClaudeBackgroundWorkBlocksQueryReplacementError()],
    ["an unreadable append file", new ClaudeAppendSystemPromptFileError({ path: "missing.md" })],
    [
      "an MCP registration timeout",
      new ClaudeAgentSdkQueryRunnerError({
        method: "setMcpServers",
        cause: new ClaudeMcpRegistrationTimeoutError(),
      }),
    ],
    // Claude Code ends the query with "No message found with message.uuid" before the prompt.
    [
      "a resume point Claude rejects",
      new ProviderAdapter.ProviderAdapterProtocolError({
        driver: CLAUDE_DRIVER,
        detail: "Claude provider query ended before the turn could start.",
      }),
    ],
  ] as const)("keeps the native session after turns refused for %s", ([, refusalCause]) =>
    Effect.gen(function* () {
      const cwd = yield* checkpointWorkspace("refused-start-keeps-native");
      const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const refuseStarts = yield* Ref.make(0);
      const generation = yield* Ref.make(0);
      const registry = ProviderAdapterRegistry.layerFromAdapters([
        makeTestAdapter({
          instanceId: CLAUDE_MODEL_SELECTION.instanceId,
          driver: CLAUDE_DRIVER,
          capabilities: ClaudeProviderCapabilitiesV2,
          modelSelection: CLAUDE_MODEL_SELECTION,
          responseByRunOrdinal: {},
          capturedTurns,
          refuseStarts,
          refusalCause,
          nativeThreadGeneration: generation,
        }),
      ]);
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const run = Effect.fn("run")(function* (ordinal: number) {
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            origin: { kind: "user" as const },
            commandId: CommandId.make(`refused-start:${ordinal}`),
            threadId,
            messageId: MessageId.make(`refused-start:${ordinal}`),
            createdBy: "user",
            creationSource: "web",
            text: `Request ${ordinal}`,
            attachments: [],
            modelSelection: CLAUDE_MODEL_SELECTION,
            dispatchMode: { type: "start_immediately" },
          });
          yield* orchestrator.streamStoredEvents.pipe(
            Stream.filter(
              ({ event }) =>
                event.type === "run.updated" &&
                event.payload.ordinal === ordinal &&
                (event.payload.status === "completed" || event.payload.status === "failed"),
            ),
            Stream.runHead,
          );
          yield* worker.drain();
          return (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1)?.status;
        });
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make("refused-start:create"),
          threadId,
          projectId,
          createdBy: "user",
          creationSource: "web",
          title: "Refused start",
          modelSelection: CLAUDE_MODEL_SELECTION,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
        });
        assert.equal(yield* run(1), "completed");
        yield* Ref.set(refuseStarts, 2);
        assert.equal(yield* run(2), "failed");
        assert.equal(yield* run(3), "failed");
        assert.equal(yield* run(4), "completed");

        const turns = yield* Ref.get(capturedTurns);
        assert.equal(turns.length, 2);
        assert.equal(yield* Ref.get(generation), 1);
        assert.equal(turns[1]?.nativeThreadId, turns[0]?.nativeThreadId);
        assert.include(turns[1]?.text, "Request 2");
        assert.include(turns[1]?.text, "Request 3");
      }).pipe(
        Effect.provide(
          ProviderReplayHarness.layerWithRegistry(
            {
              name: "refused-start-keeps-native",
              runtimePolicyOverride: {
                cwd,
                approvalPolicy: "never",
                sandboxPolicy: { type: "readOnly" },
              },
            },
            registry,
          ),
        ),
      );
    }),
  );

  it.live.each(
    (
      [
        ["failed", false, false, false],
        ["failed", true, true, true],
        ["interrupted", false, true, false],
        ["interrupted", true, false, true],
        ["cancelled", false, false, false],
        ["cancelled", true, true, false],
      ] as const
    ).map(
      ([status, queued, returning, native]) =>
        [
          `${status} context ${queued ? "through the queue" : "immediately"} to ${returning ? "a returning" : "a new"} provider via ${native ? "native history" : "text"}`,
          { status, queued, returning, native },
        ] as const,
    ),
  )("hands off %s", ([, { status, queued, returning, native }]) =>
    Effect.gen(function* () {
      const cwd = yield* checkpointWorkspace(`handoff-${status}-${queued}-${returning}`);
      const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const injectedHistory = yield* Ref.make<ReadonlyArray<unknown>>([]);
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const sourceOrdinal = returning ? 2 : 1;
      const sourceSelection = returning ? CLAUDE_MODEL_SELECTION : CODEX_MODEL_SELECTION;
      const targetSelection = returning ? CODEX_MODEL_SELECTION : CLAUDE_MODEL_SELECTION;
      const originalPrompt = "Keep the release marker violet and preserve the existing API.";
      const partialResponse = "I checked the API and found the release configuration.";
      const layerRegistry = ProviderAdapterRegistry.layerFromAdapters(
        (
          [
            [CODEX_MODEL_SELECTION, CODEX_DRIVER, CodexProviderCapabilitiesV2],
            [CLAUDE_MODEL_SELECTION, CLAUDE_DRIVER, ClaudeProviderCapabilitiesV2],
          ] as const
        ).map(([modelSelection, driver, capabilities]) =>
          makeTestAdapter({
            instanceId: modelSelection.instanceId,
            driver,
            capabilities,
            modelSelection,
            responseByRunOrdinal: { [sourceOrdinal]: partialResponse },
            capturedTurns,
            ...(native && modelSelection.instanceId === targetSelection.instanceId
              ? { injectedHistory }
              : {}),
            ...(modelSelection.instanceId === sourceSelection.instanceId
              ? {
                  failedRunOrdinals: new Set(status === "failed" ? [sourceOrdinal] : []),
                  interruptedRunOrdinals: new Set(status === "interrupted" ? [sourceOrdinal] : []),
                  cancelledRunOrdinals: new Set(status === "cancelled" ? [sourceOrdinal] : []),
                  holdRunOrdinal: sourceOrdinal,
                  holdFirstTurn: started,
                  releaseFirstTurn: release,
                }
              : {}),
          }),
        ),
      );
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const waitForRun = (
          ordinal: number,
          expectedStatus: "completed" | "failed" | "interrupted" | "cancelled",
        ) =>
          orchestrator.streamStoredEvents.pipe(
            Stream.filter(
              ({ event }) =>
                event.type === "run.updated" &&
                event.threadId === threadId &&
                event.payload.ordinal === ordinal &&
                event.payload.status === expectedStatus,
            ),
            Stream.runHead,
            Effect.andThen(worker.drain()),
          );
        const dispatch = (
          key: string,
          text: string,
          modelSelection: ModelSelection,
          queue = false,
        ) =>
          orchestrator.dispatch({
            type: "message.dispatch",
            origin: { kind: "user" as const },
            commandId: CommandId.make(`command:handoff:${key}`),
            threadId,
            messageId: MessageId.make(`message:handoff:${key}`),
            createdBy: "user",
            creationSource: "web",
            text,
            attachments: [],
            modelSelection,
            dispatchMode: { type: queue ? "queue_after_active" : "start_immediately" },
          });
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make("command:handoff:create"),
          threadId,
          projectId,
          createdBy: "user",
          creationSource: "web",
          title: "Interrupted provider handoff",
          modelSelection: CODEX_MODEL_SELECTION,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
        });
        if (returning) {
          yield* dispatch("initial", "Earlier successful request.", CODEX_MODEL_SELECTION);
          yield* waitForRun(1, "completed");
        }
        yield* dispatch("source", originalPrompt, sourceSelection);
        yield* Deferred.await(started);
        if (queued) {
          yield* dispatch("target", "Continue", targetSelection, true);
          assert.equal(
            (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1)?.status,
            "queued",
          );
        }
        yield* Deferred.succeed(release, undefined);
        yield* waitForRun(sourceOrdinal, status);
        if (!queued) {
          yield* dispatch("target", "Continue", targetSelection);
        }
        yield* waitForRun(sourceOrdinal + 1, "completed");
        const projection = yield* orchestrator.getThreadProjection(threadId);
        const targetRun = projection.runs.at(-1)!;
        const handoff = projection.contextHandoffs.find(
          (candidate) => candidate.id === targetRun.contextHandoffId,
        );
        assert.isDefined(handoff);
        assert.equal(
          handoff?.strategy,
          returning ? "delta_since_target_last_seen" : "full_thread_summary",
        );
        assert.deepEqual(handoff?.coveredRunOrdinals, {
          from: sourceOrdinal,
          to: sourceOrdinal,
        });
        const delivered = (yield* Ref.get(capturedTurns)).at(-1)!;
        const history = yield* Ref.get(injectedHistory);
        const deliveredHistory = native ? yield* encodeJson(history) : delivered.text;
        assert.include(deliveredHistory, originalPrompt);
        assert.include(deliveredHistory, partialResponse);
        assert.include(deliveredHistory, `run-status=${status}`);
        if (native) {
          assert.equal(delivered.text, "Continue");
          assert.notInclude(deliveredHistory, '"text":"Continue"');
          assert.include(deliveredHistory, '"role":"assistant"');
          assert.include(deliveredHistory, '"role":"user"');
          assert.equal(handoff?.delivery?.status, "injected");
        } else {
          assert.include(delivered.text, "User message:\nContinue");
          assert.equal(handoff?.delivery?.status, "inline");
        }
        assert.notInclude(deliveredHistory, "Earlier successful request.");
        yield* dispatch("back", "Finish the remaining work", sourceSelection);
        yield* waitForRun(sourceOrdinal + 2, "completed");
        const back = (yield* Ref.get(capturedTurns)).at(-1)!;
        assert.notInclude(back.text, originalPrompt);
        assert.notInclude(back.text, partialResponse);
      }).pipe(
        Effect.provide(
          ProviderReplayHarness.layerWithRegistry(
            {
              name: `handoff-${status}-${queued}-${returning}`,
              runtimePolicyOverride: {
                cwd,
                approvalPolicy: "never",
                sandboxPolicy: {
                  type: "readOnly",
                  access: { type: "fullAccess" },
                  networkAccess: false,
                },
              },
            },
            layerRegistry,
          ),
        ),
      );
    }),
  );

  // regression: #15993 weave_worktree_handoff releases the Claude session that runs it. Nothing
  // was left to report how the call ended, so it stayed running and the thread stayed Waiting.
  it.live("interrupts the handoff tool call that releases its own session", () =>
    Effect.gen(function* () {
      const key = "handoff-cuts-off-tool-call";
      const worktreePath = yield* checkpointWorkspace(key);
      const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const started = yield* Deferred.make<void>();
      const toolCallId = TurnItemId.make(`turn-item:${key}`);
      const scenarioThreadId = ThreadId.make(`thread:${key}`);
      const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
        makeTestAdapter({
          instanceId: CLAUDE_MODEL_SELECTION.instanceId,
          driver: CLAUDE_DRIVER,
          capabilities: ClaudeProviderCapabilitiesV2,
          modelSelection: CLAUDE_MODEL_SELECTION,
          responseByRunOrdinal: {},
          capturedTurns,
          holdFirstTurn: started,
          heldRunningToolCall: {
            id: toolCallId,
            toolName: "mcp__weave__weave_worktree_handoff",
          },
          backgroundTasksEndWithProcess: true,
        }),
        makeTestAdapter({
          instanceId: CODEX_MODEL_SELECTION.instanceId,
          driver: CODEX_DRIVER,
          capabilities: CodexProviderCapabilitiesV2,
          modelSelection: CODEX_MODEL_SELECTION,
          responseByRunOrdinal: {},
          capturedTurns,
        }),
      ]);
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const awaitEvent = (predicate: (event: OrchestrationV2DomainEvent) => boolean) =>
          orchestrator.streamDomainEvents.pipe(
            Stream.filter(predicate),
            Stream.take(1),
            Stream.runDrain,
            Effect.forkScoped,
          );
        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make(`command:${key}:create`),
          threadId: scenarioThreadId,
          projectId: ProjectId.make(`project:${key}`),
          title: "Tool call releases its session",
          modelSelection: CLAUDE_MODEL_SELECTION,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
        });
        const toolCallRunning = yield* awaitEvent(
          (event) =>
            event.type === "turn-item.updated" &&
            event.payload.id === toolCallId &&
            event.payload.status === "running",
        );
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          origin: { kind: "user" as const },
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make(`command:${key}:message`),
          threadId: scenarioThreadId,
          messageId: MessageId.make(`message:${key}`),
          text: "Release this session",
          attachments: [],
          modelSelection: CLAUDE_MODEL_SELECTION,
          dispatchMode: { type: "start_immediately" },
        });
        yield* Deferred.await(started);
        yield* Fiber.join(toolCallRunning);

        // The handoff itself is not a failure: the run completes once the session closes.
        const runSettled = yield* awaitEvent(
          (event) => event.type === "run.updated" && event.payload.status === "completed",
        );
        yield* orchestrator.dispatch({
          type: "thread.metadata.update",
          commandId: CommandId.make(`command:${key}:release`),
          threadId: scenarioThreadId,
          branch: `weave/${key}`,
          worktreePath,
          expectedWorktreePath: null,
          // As weave_worktree_handoff sends it; a client change would be refused mid-run.
          workspaceChange: "agent-handoff",
        });
        yield* worker.drain();
        yield* Fiber.join(runSettled);
        yield* worker.drain();

        const projection = yield* orchestrator.getThreadProjection(scenarioThreadId);
        assert.equal(projection.runs.at(-1)?.status, "completed");
        const toolCall = projection.turnItems.find((item) => item.id === toolCallId);
        assert.equal(toolCall?.status, "interrupted");
        assert.isNotNull(toolCall?.completedAt);
        assert.deepEqual(
          derivePendingBackgroundWork({
            latestRun: projection.runs.at(-1),
            providerThreads: projection.providerThreads,
            turnItems: projection.turnItems,
            activeProviderThreadId: projection.thread.activeProviderThreadId,
            runs: projection.runs,
          }),
          [],
        );
      }).pipe(
        Effect.provide(ProviderReplayHarness.layerWithRegistry({ name: key }, layerRegistry)),
      );
    }),
  );

  it.live("checks the queued provider's capability while the current provider stays running", () =>
    Effect.gen(function* () {
      for (const scenario of [
        { activeSupportsQueue: false, selectedSupportsQueue: true },
        { activeSupportsQueue: true, selectedSupportsQueue: false },
      ]) {
        const key = `active-${scenario.activeSupportsQueue}-selected-${scenario.selectedSupportsQueue}`;
        const cwd = yield* checkpointWorkspace(`queued-capability-${key}`);
        const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const started = yield* Deferred.make<void>();
        const scenarioThreadId = ThreadId.make(`thread:queued-capability:${key}`);
        const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
          makeTestAdapter({
            instanceId: CODEX_MODEL_SELECTION.instanceId,
            driver: CODEX_DRIVER,
            capabilities: {
              ...CodexProviderCapabilitiesV2,
              turns: {
                ...CodexProviderCapabilitiesV2.turns,
                supportsQueuedMessages: scenario.activeSupportsQueue,
              },
            },
            modelSelection: CODEX_MODEL_SELECTION,
            responseByRunOrdinal: {},
            capturedTurns,
            holdFirstTurn: started,
          }),
          makeTestAdapter({
            instanceId: CLAUDE_MODEL_SELECTION.instanceId,
            driver: CLAUDE_DRIVER,
            capabilities: {
              ...ClaudeProviderCapabilitiesV2,
              turns: {
                ...ClaudeProviderCapabilitiesV2.turns,
                supportsQueuedMessages: scenario.selectedSupportsQueue,
              },
            },
            modelSelection: CLAUDE_MODEL_SELECTION,
            responseByRunOrdinal: {},
            capturedTurns,
          }),
        ]);
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          yield* orchestrator.dispatch({
            type: "thread.create",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make(`command:queued-capability:create:${key}`),
            threadId: scenarioThreadId,
            projectId: ProjectId.make(`project:queued-capability:${key}`),
            title: "Queued capability",
            modelSelection: CODEX_MODEL_SELECTION,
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
            commandId: CommandId.make(`command:queued-capability:first:${key}`),
            threadId: scenarioThreadId,
            messageId: MessageId.make(`message:queued-capability:first:${key}`),
            text: "Current Codex turn",
            attachments: [],
            modelSelection: CODEX_MODEL_SELECTION,
            dispatchMode: { type: "start_immediately" },
          });
          yield* Deferred.await(started);
          yield* worker.drain();
          const queue = orchestrator.dispatch({
            type: "message.dispatch",
            origin: { kind: "user" as const },
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make(`command:queued-capability:claude:${key}`),
            threadId: scenarioThreadId,
            messageId: MessageId.make(`message:queued-capability:claude:${key}`),
            text: "Queued Claude turn",
            attachments: [],
            modelSelection: CLAUDE_MODEL_SELECTION,
            dispatchMode: { type: "queue_after_active" },
          });
          if (scenario.selectedSupportsQueue) {
            yield* queue;
          } else {
            const error = yield* queue.pipe(Effect.flip);
            assert.instanceOf(error, Orchestrator.OrchestratorDispatchError);
            assert.instanceOf(error.cause, CommandPolicyCapabilityUnsupportedError);
            assert.equal(error.cause.capability, "queued_messages");
          }
          const projection = yield* orchestrator.getThreadProjection(scenarioThreadId);
          assert.deepEqual(
            projection.runs.map((run) => run.status),
            scenario.selectedSupportsQueue ? ["running", "queued"] : ["running"],
          );
          assert.deepEqual(projection.thread.modelSelection, CODEX_MODEL_SELECTION);
        }).pipe(
          Effect.provide(
            ProviderReplayHarness.layerWithRegistry(
              {
                name: `queued-capability-${key}`,
                runtimePolicyOverride: {
                  cwd,
                  approvalPolicy: "never",
                  sandboxPolicy: {
                    type: "readOnly",
                    access: { type: "fullAccess" },
                    networkAccess: false,
                  },
                },
              },
              layerRegistry,
            ),
          ),
        );
      }
    }),
  );

  it.live("hands a completed Grok restart's context to earlier queued Codex and later Claude", () =>
    Effect.gen(function* () {
      const cwd = yield* checkpointWorkspace("queued-steer-provider-switch");
      const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const started = yield* Deferred.make<void>();
      const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
        makeTestAdapter({
          instanceId: CODEX_MODEL_SELECTION.instanceId,
          driver: CODEX_DRIVER,
          capabilities: CodexProviderCapabilitiesV2,
          modelSelection: CODEX_MODEL_SELECTION,
          responseByRunOrdinal: { 2: "Codex queued response" },
          capturedTurns,
          holdFirstTurn: started,
        }),
        makeTestAdapter({
          instanceId: CLAUDE_MODEL_SELECTION.instanceId,
          driver: CLAUDE_DRIVER,
          capabilities: ClaudeProviderCapabilitiesV2,
          modelSelection: CLAUDE_MODEL_SELECTION,
          responseByRunOrdinal: { 3: "Claude queued response" },
          capturedTurns,
        }),
        makeTestAdapter({
          instanceId: GROK_MODEL_SELECTION.instanceId,
          driver: GROK_DRIVER,
          capabilities: AcpProviderCapabilitiesV2,
          modelSelection: GROK_MODEL_SELECTION,
          responseByRunOrdinal: { 1: "Grok steered response" },
          capturedTurns,
        }),
      ]);
      const queuedThreadId = ThreadId.make("thread:queued-steer-provider-switch");
      const projection = yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const eventSink = yield* EventSink.EventSinkV2;
        const dispatch = (
          key: string,
          modelSelection: ModelSelection,
          dispatchMode: Extract<
            OrchestrationV2Command,
            { readonly type: "message.dispatch" }
          >["dispatchMode"],
        ) =>
          orchestrator.dispatch({
            type: "message.dispatch",
            origin: { kind: "user" as const },
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make(`command:queued-steer-provider-switch:${key}`),
            threadId: queuedThreadId,
            messageId: MessageId.make(`message:queued-steer-provider-switch:${key}`),
            text: `Prompt ${key}`,
            attachments: [],
            modelSelection,
            dispatchMode,
          });
        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("command:queued-steer-provider-switch:create"),
          threadId: queuedThreadId,
          projectId: ProjectId.make("project:queued-steer-provider-switch"),
          title: "Queued steer provider switch",
          modelSelection: CODEX_MODEL_SELECTION,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: cwd,
        });
        yield* dispatch("first", CODEX_MODEL_SELECTION, { type: "start_immediately" });
        yield* Deferred.await(started);
        yield* worker.drain();
        yield* dispatch("codex-queued", CODEX_MODEL_SELECTION, { type: "queue_after_active" });
        yield* dispatch("claude-queued", CLAUDE_MODEL_SELECTION, { type: "queue_after_active" });
        const beforeSteer = yield* orchestrator.getThreadProjection(queuedThreadId);
        assert.deepEqual(
          beforeSteer.runs.map((run) => run.status),
          ["running", "queued", "queued"],
        );
        assert.equal(beforeSteer.thread.providerInstanceId, CODEX_MODEL_SELECTION.instanceId);
        assert.lengthOf(beforeSteer.contextHandoffs, 0);
        const now = yield* DateTime.now;
        yield* eventSink.write({
          events: [
            {
              id: EventId.make("event:queued-steer-provider-switch:first-turn-running"),
              type: "provider-turn.updated",
              threadId: queuedThreadId,
              runId: beforeSteer.runs[0]!.id,
              nodeId: beforeSteer.runs[0]!.rootNodeId!,
              driver: CODEX_DRIVER,
              providerInstanceId: CODEX_MODEL_SELECTION.instanceId,
              occurredAt: now,
              payload: {
                id: ProviderTurnId.make("provider-turn:queued-steer-provider-switch:first"),
                providerThreadId: beforeSteer.runs[0]!.providerThreadId!,
                nodeId: beforeSteer.runs[0]!.rootNodeId!,
                runAttemptId: beforeSteer.runs[0]!.activeAttemptId!,
                nativeTurnRef: null,
                ordinal: 1,
                status: "running",
                startedAt: now,
                completedAt: null,
              },
            },
          ],
        });
        const queuedClaudeCompleted = yield* orchestrator.streamStoredEvents.pipe(
          Stream.filter(
            (event) =>
              event.event.type === "run.updated" &&
              event.event.runId === beforeSteer.runs[2]?.id &&
              event.event.payload.status === "completed",
          ),
          Stream.runHead,
          Effect.forkScoped,
        );
        yield* dispatch("grok-steer", GROK_MODEL_SELECTION, {
          type: "restart_active",
          targetRunId: beforeSteer.runs[0]!.id,
        });
        const afterSteer = yield* orchestrator.getThreadProjection(queuedThreadId);
        assert.deepEqual(afterSteer.thread.modelSelection, GROK_MODEL_SELECTION);
        const interruptedTurn = afterSteer.providerTurns.find(
          (turn) => turn.runAttemptId === beforeSteer.runs[0]?.activeAttemptId,
        )!;
        const interruptedAttempt = afterSteer.attempts.find(
          (attempt) => attempt.id === beforeSteer.runs[0]?.activeAttemptId,
        )!;
        const interruptedAt = yield* DateTime.now;
        yield* eventSink.write({
          events: [
            {
              id: EventId.make("event:queued-steer-provider-switch:first-turn-interrupted"),
              type: "provider-turn.updated",
              threadId: queuedThreadId,
              runId: beforeSteer.runs[0]!.id,
              nodeId: beforeSteer.runs[0]!.rootNodeId!,
              driver: CODEX_DRIVER,
              providerInstanceId: CODEX_MODEL_SELECTION.instanceId,
              occurredAt: interruptedAt,
              payload: {
                ...interruptedTurn,
                status: "interrupted",
                completedAt: interruptedAt,
              },
            },
            {
              id: EventId.make("event:queued-steer-provider-switch:first-attempt-interrupted"),
              type: "run-attempt.updated",
              threadId: queuedThreadId,
              runId: beforeSteer.runs[0]!.id,
              nodeId: beforeSteer.runs[0]!.rootNodeId!,
              providerInstanceId: CODEX_MODEL_SELECTION.instanceId,
              occurredAt: interruptedAt,
              payload: {
                ...interruptedAttempt,
                status: "interrupted",
                completedAt: interruptedAt,
              },
            },
          ],
        });
        yield* worker.drain();
        yield* Fiber.join(queuedClaudeCompleted);
        return yield* orchestrator.getThreadProjection(queuedThreadId);
      }).pipe(
        Effect.provide(
          ProviderReplayHarness.layerWithRegistry(
            {
              name: "queued-steer-provider-switch",
              runtimePolicyOverride: {
                cwd,
                approvalPolicy: "never",
                sandboxPolicy: {
                  type: "readOnly",
                  access: { type: "fullAccess" },
                  networkAccess: false,
                },
              },
            },
            layerRegistry,
          ),
        ),
      );
      assert.deepEqual(
        projection.runs.map((run) => [run.providerInstanceId, run.status]),
        [
          [GROK_MODEL_SELECTION.instanceId, "completed"],
          [CODEX_MODEL_SELECTION.instanceId, "completed"],
          [CLAUDE_MODEL_SELECTION.instanceId, "completed"],
        ],
      );
      const turns = yield* Ref.get(capturedTurns);
      assert.deepEqual(
        turns.map((turn) => turn.driver),
        [CODEX_DRIVER, GROK_DRIVER, CODEX_DRIVER, CLAUDE_DRIVER],
      );
      assert.include(turns[2]?.text ?? "", "Grok steered response");
      assert.include(turns[3]?.text ?? "", "Grok steered response");
      assert.include(turns[3]?.text ?? "", "Codex queued response");
      assert.deepEqual(
        projection.contextHandoffs.map((handoff) => handoff.targetRunId),
        [projection.runs[0]?.id, projection.runs[1]?.id, projection.runs[2]?.id],
      );
    }),
  );

  it.live.each([
    { label: "steered send", deliveryIntent: "steer", restartOnly: false },
    { label: "automatic send", deliveryIntent: "auto", restartOnly: false },
    // A provider that can only restart its turn turns an automatic send into a restart.
    {
      label: "automatic send to a restart-only provider",
      deliveryIntent: "auto",
      restartOnly: true,
    },
  ] as const)(
    "queues every $label that picks another provider and keeps it off the running command's turn",
    ({ deliveryIntent, restartOnly }) =>
      Effect.gen(function* () {
        const key = `switch-during-run-${deliveryIntent}${restartOnly ? "-restart-only" : ""}`;
        const cwd = yield* checkpointWorkspace(key);
        const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const started = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const commandItemId = TurnItemId.make(`turn-item:${key}:benchmark`);
        const switchThreadId = ThreadId.make(`thread:${key}`);
        const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
          makeTestAdapter({
            instanceId: CODEX_MODEL_SELECTION.instanceId,
            driver: CODEX_DRIVER,
            capabilities: restartOnly
              ? {
                  ...CodexProviderCapabilitiesV2,
                  turns: {
                    ...CodexProviderCapabilitiesV2.turns,
                    supportsActiveSteering: false,
                    supportsQueuedMessages: false,
                  },
                }
              : CodexProviderCapabilitiesV2,
            modelSelection: CODEX_MODEL_SELECTION,
            responseByRunOrdinal: { 1: "Benchmark finished on Codex" },
            capturedTurns,
            holdFirstTurn: started,
            releaseFirstTurn: release,
            heldRunningToolCall: { id: commandItemId, toolName: "Bash" },
          }),
          makeTestAdapter({
            instanceId: CLAUDE_MODEL_SELECTION.instanceId,
            driver: CLAUDE_DRIVER,
            capabilities: ClaudeProviderCapabilitiesV2,
            modelSelection: CLAUDE_MODEL_SELECTION,
            responseByRunOrdinal: {},
            capturedTurns,
          }),
        ]);
        const projection = yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          yield* orchestrator.dispatch({
            type: "thread.create",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make(`command:${key}:create`),
            threadId: switchThreadId,
            projectId: ProjectId.make(`project:${key}`),
            title: "Provider switch during a run",
            modelSelection: CODEX_MODEL_SELECTION,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: cwd,
          });
          const commandRunning = yield* orchestrator.streamDomainEvents.pipe(
            Stream.filter(
              (event) =>
                event.type === "turn-item.updated" &&
                event.payload.id === commandItemId &&
                event.payload.status === "running",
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
            commandId: CommandId.make(`command:${key}:benchmark`),
            threadId: switchThreadId,
            messageId: MessageId.make(`message:${key}:benchmark`),
            text: "Run the benchmark",
            attachments: [],
            modelSelection: CODEX_MODEL_SELECTION,
            dispatchMode: { type: "start_immediately" },
          });
          yield* Deferred.await(started);
          yield* Fiber.join(commandRunning);
          yield* worker.drain();
          // As the composer sends it while a turn runs.
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            origin: { kind: "user" as const },
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make(`command:${key}:switch`),
            threadId: switchThreadId,
            messageId: MessageId.make(`message:${key}:switch`),
            text: "Continue on Claude",
            attachments: [],
            modelSelection: CLAUDE_MODEL_SELECTION,
            deliveryIntent,
            dispatchMode: { type: "start_immediately" },
          });
          yield* worker.drain();
          const waiting = yield* orchestrator.getThreadProjection(switchThreadId);
          assert.deepEqual(
            waiting.runs.map((run) => [run.providerInstanceId, run.status]),
            [
              [CODEX_MODEL_SELECTION.instanceId, "running"],
              [CLAUDE_MODEL_SELECTION.instanceId, "queued"],
            ],
          );
          assert.deepEqual(
            waiting.attempts
              .filter((attempt) => attempt.runId === waiting.runs[0]!.id)
              .map((attempt) => attempt.status),
            ["running"],
          );
          assert.equal(
            waiting.turnItems.find((item) => item.id === commandItemId)?.status,
            "running",
          );
          assert.equal(waiting.thread.providerInstanceId, CODEX_MODEL_SELECTION.instanceId);
          // Send now would steer it into the running turn, which only a restart could take.
          const sentNow = yield* orchestrator
            .dispatch({
              type: "queued-message.promote-to-steer",
              commandId: CommandId.make(`command:${key}:send-now`),
              threadId: switchThreadId,
              queuedRunId: waiting.runs[1]!.id,
              targetRunId: waiting.runs[0]!.id,
            })
            .pipe(Effect.flip);
          assert.instanceOf(sentNow, Orchestrator.OrchestratorDispatchError);
          yield* worker.drain();
          const afterSendNow = yield* orchestrator.getThreadProjection(switchThreadId);
          assert.deepEqual(
            afterSendNow.runs.map((run) => [run.providerInstanceId, run.status]),
            [
              [CODEX_MODEL_SELECTION.instanceId, "running"],
              [CLAUDE_MODEL_SELECTION.instanceId, "queued"],
            ],
          );
          assert.lengthOf(
            afterSendNow.attempts.filter((attempt) => attempt.runId === waiting.runs[0]!.id),
            1,
          );
          assert.equal(
            afterSendNow.turnItems.find((item) => item.id === commandItemId)?.status,
            "running",
          );
          yield* Deferred.succeed(release, undefined);
          yield* worker.drain();
          yield* waitForIdle(switchThreadId);
          yield* worker.drain();
          return yield* orchestrator.getThreadProjection(switchThreadId);
        }).pipe(
          Effect.provide(
            ProviderReplayHarness.layerWithRegistry(
              {
                name: key,
                runtimePolicyOverride: {
                  cwd,
                  approvalPolicy: "never",
                  sandboxPolicy: {
                    type: "readOnly",
                    access: { type: "fullAccess" },
                    networkAccess: false,
                  },
                },
              },
              layerRegistry,
            ),
          ),
        );
        assert.deepEqual(
          projection.runs.map((run) => [run.providerInstanceId, run.status]),
          [
            [CODEX_MODEL_SELECTION.instanceId, "completed"],
            [CLAUDE_MODEL_SELECTION.instanceId, "completed"],
          ],
        );
        assert.equal(projection.thread.providerInstanceId, CLAUDE_MODEL_SELECTION.instanceId);
        const turns = yield* Ref.get(capturedTurns);
        assert.deepEqual(
          turns.map((turn) => turn.driver),
          [CODEX_DRIVER, CLAUDE_DRIVER],
        );
        assert.include(turns[1]!.text, "Benchmark finished on Codex");
        assert.include(turns[1]!.text, "Continue on Claude");
        assert.deepEqual(
          projection.contextHandoffs.map((handoff) => handoff.targetRunId),
          [projection.runs[1]!.id],
        );
      }),
  );

  it.live("resumes a queued account switch without requiring a portable handoff", () =>
    Effect.gen(function* () {
      const cwd = yield* checkpointWorkspace("queued-account-switch");
      const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const started = yield* Deferred.make<void>();
      const alternateSelection: ModelSelection = {
        ...CODEX_MODEL_SELECTION,
        instanceId: ProviderInstanceId.make("codex-alternate"),
      };
      const alternateCapabilities = {
        ...CodexProviderCapabilitiesV2,
        canConsumeHandoffSummaries: false,
      };
      const adapters = [
        makeTestAdapter({
          instanceId: CODEX_MODEL_SELECTION.instanceId,
          driver: CODEX_DRIVER,
          capabilities: CodexProviderCapabilitiesV2,
          modelSelection: CODEX_MODEL_SELECTION,
          responseByRunOrdinal: {},
          capturedTurns,
          holdFirstTurn: started,
        }),
        makeTestAdapter({
          instanceId: alternateSelection.instanceId,
          driver: CODEX_DRIVER,
          capabilities: alternateCapabilities,
          modelSelection: alternateSelection,
          responseByRunOrdinal: { 2: "Alternate account complete" },
          capturedTurns,
        }),
      ];
      const layerRegistry = Layer.succeed(
        ProviderAdapterRegistry.ProviderAdapterRegistryV2,
        ProviderAdapterRegistry.ProviderAdapterRegistryV2.of({
          get: (instanceId) => {
            const adapter = adapters.find((candidate) => candidate.instanceId === instanceId);
            return adapter === undefined
              ? Effect.fail(
                  new ProviderAdapterRegistry.ProviderAdapterRegistryLookupError({ instanceId }),
                )
              : Effect.succeed(adapter);
          },
          list: () => Effect.succeed(adapters.map((adapter) => adapter.instanceId)),
          getMetadata: (instanceId) => {
            const adapter = adapters.find((candidate) => candidate.instanceId === instanceId);
            return adapter === undefined
              ? Effect.fail(
                  new ProviderAdapterRegistry.ProviderAdapterRegistryLookupError({ instanceId }),
                )
              : Effect.succeed({
                  driver: CODEX_DRIVER,
                  continuationKey: "codex:shared-native-account-history",
                  enabled: true,
                  capabilities:
                    instanceId === alternateSelection.instanceId
                      ? alternateCapabilities
                      : CodexProviderCapabilitiesV2,
                });
          },
        }),
      );
      const queuedThreadId = ThreadId.make("thread:queued-account-switch");
      const projection = yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const eventSink = yield* EventSink.EventSinkV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("command:queued-account-switch:create"),
          threadId: queuedThreadId,
          projectId: ProjectId.make("project:queued-account-switch"),
          title: "Queued account switch",
          modelSelection: CODEX_MODEL_SELECTION,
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
          commandId: CommandId.make("command:queued-account-switch:first"),
          threadId: queuedThreadId,
          messageId: MessageId.make("message:queued-account-switch:first"),
          text: "First account turn",
          attachments: [],
          modelSelection: CODEX_MODEL_SELECTION,
          dispatchMode: { type: "start_immediately" },
        });
        yield* Deferred.await(started);
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          origin: { kind: "user" as const },
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("command:queued-account-switch:second"),
          threadId: queuedThreadId,
          messageId: MessageId.make("message:queued-account-switch:second"),
          text: "Alternate account turn",
          attachments: [],
          modelSelection: alternateSelection,
          dispatchMode: { type: "queue_after_active" },
        });
        const queued = yield* orchestrator.getThreadProjection(queuedThreadId);
        assert.deepEqual(
          queued.runs.map((run) => run.status),
          ["running", "queued"],
        );
        assert.equal(queued.thread.providerInstanceId, CODEX_MODEL_SELECTION.instanceId);
        const sourceNativeRef = queued.providerThreads.find(
          (providerThread) => providerThread.id === queued.runs[0]?.providerThreadId,
        )?.nativeThreadRef;
        assert.isNotNull(sourceNativeRef);
        const now = yield* DateTime.now;
        yield* eventSink.write({
          events: [
            {
              id: EventId.make("event:queued-account-switch:first-complete"),
              type: "run.updated",
              threadId: queuedThreadId,
              runId: queued.runs[0]!.id,
              providerInstanceId: CODEX_MODEL_SELECTION.instanceId,
              occurredAt: now,
              payload: { ...queued.runs[0]!, status: "completed", completedAt: now },
            },
          ],
        });
        yield* orchestrator.resumeQueuedRuns;
        yield* orchestrator.streamStoredEvents.pipe(
          Stream.filter(
            (event) =>
              event.event.type === "run.updated" &&
              event.event.runId === queued.runs[1]?.id &&
              event.event.payload.status === "completed",
          ),
          Stream.runHead,
        );
        yield* worker.drain();
        const delivered = yield* orchestrator.getThreadProjection(queuedThreadId);
        const targetNativeRef = delivered.providerThreads.find(
          (providerThread) => providerThread.id === delivered.runs[1]?.providerThreadId,
        )?.nativeThreadRef;
        assert.deepEqual(targetNativeRef, sourceNativeRef);
        return delivered;
      }).pipe(
        Effect.provide(
          ProviderReplayHarness.layerWithRegistry(
            {
              name: "queued-account-switch",
              runtimePolicyOverride: {
                cwd,
                approvalPolicy: "never",
                sandboxPolicy: {
                  type: "readOnly",
                  access: { type: "fullAccess" },
                  networkAccess: false,
                },
              },
            },
            layerRegistry,
          ),
        ),
      );
      assert.deepEqual(
        projection.runs.map((run) => [run.providerInstanceId, run.status]),
        [
          [CODEX_MODEL_SELECTION.instanceId, "completed"],
          [alternateSelection.instanceId, "completed"],
        ],
      );
      assert.lengthOf(projection.contextHandoffs, 0);
      assert.deepEqual(
        (yield* Ref.get(capturedTurns)).map((turn) => turn.text),
        ["First account turn", "Alternate account turn"],
      );
    }),
  );

  it.live("finishes earlier queued Codex turns before handing context to queued Claude", () =>
    Effect.gen(function* () {
      const cwd = yield* checkpointWorkspace("queued-provider-switch");
      const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const started = yield* Deferred.make<void>();
      const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
        makeTestAdapter({
          instanceId: ProviderInstanceId.make("codex"),
          driver: CODEX_DRIVER,
          capabilities: CodexProviderCapabilitiesV2,
          modelSelection: CODEX_MODEL_SELECTION,
          responseByRunOrdinal: {
            1: "Codex current turn complete",
            5: "Codex combined queued turn complete",
          },
          capturedTurns,
          holdFirstTurn: started,
        }),
        makeTestAdapter({
          instanceId: ProviderInstanceId.make("claudeAgent"),
          driver: CLAUDE_DRIVER,
          capabilities: ClaudeProviderCapabilitiesV2,
          modelSelection: CLAUDE_MODEL_SELECTION,
          responseByRunOrdinal: { 6: "Claude turn complete" },
          capturedTurns,
        }),
      ]);
      const queuedThreadId = ThreadId.make("thread:queued-provider-switch");
      const layerDatabase = SqlitePersistence.layerMemory;
      const layerOutboxProvided = EffectOutbox.layer.pipe(Layer.provide(layerDatabase));
      const projection = yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const eventSink = yield* EventSink.EventSinkV2;
        const effectOutbox = yield* EffectOutbox.EffectOutboxV2;
        const dispatch = (ordinal: number, modelSelection: ModelSelection) =>
          orchestrator.dispatch({
            type: "message.dispatch",
            origin: { kind: "user" as const },
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make(`command:queued-provider-switch:${ordinal}`),
            threadId: queuedThreadId,
            messageId: MessageId.make(`message:queued-provider-switch:${ordinal}`),
            text: `Prompt ${ordinal}`,
            attachments: [],
            modelSelection,
            dispatchMode: {
              type: ordinal === 1 ? "start_immediately" : "queue_after_active",
            },
          });
        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("command:queued-provider-switch:create"),
          threadId: queuedThreadId,
          projectId: ProjectId.make("project:queued-provider-switch"),
          title: "Queued provider switch",
          modelSelection: CODEX_MODEL_SELECTION,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: cwd,
        });
        yield* dispatch(1, CODEX_MODEL_SELECTION);
        yield* Deferred.await(started);
        yield* dispatch(2, CODEX_MODEL_SELECTION);
        yield* dispatch(3, CODEX_MODEL_SELECTION);
        yield* dispatch(4, CLAUDE_MODEL_SELECTION);
        const queued = yield* orchestrator.getThreadProjection(queuedThreadId);
        assert.deepEqual(
          queued.runs.map((run) => run.status),
          ["running", "queued", "queued", "queued"],
        );
        assert.equal(queued.thread.activeProviderThreadId, queued.runs[0]?.providerThreadId);
        assert.equal(queued.thread.providerInstanceId, CODEX_MODEL_SELECTION.instanceId);
        assert.lengthOf(queued.contextHandoffs, 0);
        const activeSession = queued.providerSessions.find(
          (session) => session.providerInstanceId === CODEX_MODEL_SELECTION.instanceId,
        );
        assert.isDefined(activeSession);
        const now = yield* DateTime.now;
        yield* eventSink.write({
          events: [
            ...(["stopped", "error"] as const).map((status) => ({
              id: EventId.make(`event:queued-provider-switch:dead-session:${status}`),
              type: "provider-session.updated" as const,
              threadId: queuedThreadId,
              providerInstanceId: CODEX_MODEL_SELECTION.instanceId,
              occurredAt: now,
              payload: {
                ...activeSession!,
                id: ProviderSessionId.make(`provider-session:queued-provider-switch:${status}`),
                status,
              },
            })),
            {
              id: EventId.make("event:queued-provider-switch:first-response"),
              type: "turn-item.updated",
              threadId: queuedThreadId,
              runId: queued.runs[0]!.id,
              nodeId: queued.runs[0]!.rootNodeId!,
              providerInstanceId: CODEX_MODEL_SELECTION.instanceId,
              occurredAt: now,
              payload: {
                id: TurnItemId.make("turn-item:queued-provider-switch:first-response"),
                threadId: queuedThreadId,
                runId: queued.runs[0]!.id,
                nodeId: queued.runs[0]!.rootNodeId!,
                providerThreadId: queued.runs[0]!.providerThreadId,
                providerTurnId: null,
                nativeItemRef: null,
                parentItemId: null,
                ordinal: 101,
                status: "completed",
                title: null,
                startedAt: now,
                completedAt: now,
                updatedAt: now,
                type: "assistant_message",
                messageId: MessageId.make("message:queued-provider-switch:first-response"),
                text: "Codex current turn complete",
                streaming: false,
              },
            },
            {
              id: EventId.make("event:queued-provider-switch:first-complete"),
              type: "run.updated",
              threadId: queuedThreadId,
              runId: queued.runs[0]!.id,
              providerInstanceId: CODEX_MODEL_SELECTION.instanceId,
              occurredAt: now,
              payload: { ...queued.runs[0]!, status: "completed", completedAt: now },
            },
          ],
        });
        yield* orchestrator.resumeQueuedRuns;
        yield* orchestrator.streamStoredEvents.pipe(
          Stream.filter(
            (event) =>
              event.event.type === "run.updated" &&
              event.event.runId === queued.runs[3]?.id &&
              event.event.payload.status === "completed",
          ),
          Stream.runHead,
        );
        yield* worker.drain();
        const detachEvents = yield* eventSink.stream({ threadId: queuedThreadId }).pipe(
          Stream.filter((stored) => stored.event.type === "provider-session.detached"),
          Stream.take(1),
          Stream.runCollect,
        );
        assert.equal(
          detachEvents[0]?.event.type === "provider-session.detached"
            ? detachEvents[0].event.payload.providerSessionId
            : null,
          activeSession?.id,
        );
        const startCommandId = CommandId.make(`command:system:start-queued:${queued.runs[3]!.id}`);
        const detachEffects = (yield* effectOutbox.listByCommandId(startCommandId)).filter(
          (effect) => effect.request.type === "provider-session.detach",
        );
        assert.deepEqual(
          detachEffects.map((effect) =>
            effect.request.type === "provider-session.detach"
              ? effect.request.providerSessionId
              : null,
          ),
          [activeSession?.id],
        );
        return yield* orchestrator.getThreadProjection(queuedThreadId);
      }).pipe(
        Effect.provide(
          Layer.merge(
            ProviderReplayHarness.layerWithRegistry(
              {
                name: "queued-provider-switch",
                runtimePolicyOverride: {
                  cwd,
                  approvalPolicy: "never",
                  sandboxPolicy: {
                    type: "readOnly",
                    access: { type: "fullAccess" },
                    networkAccess: false,
                  },
                },
              },
              layerRegistry,
              { databaseLayer: layerDatabase },
            ),
            layerOutboxProvided,
          ),
        ),
      );
      const turns = yield* Ref.get(capturedTurns);
      const executedRuns = projection.runs.filter((run) => run.mergedIntoRunId === undefined);
      const aliases = projection.runs.filter((run) => run.mergedIntoRunId !== undefined);
      assert.lengthOf(aliases, 1);
      const combinedRun = executedRuns.find((run) => run.id === aliases[0]?.mergedIntoRunId);
      assert.isDefined(combinedRun);
      assert.equal(aliases[0]?.status, "cancelled");
      assert.includeMembers(
        [...(combinedRun.inputMessageIds ?? [])],
        [
          MessageId.make("message:queued-provider-switch:2"),
          MessageId.make("message:queued-provider-switch:3"),
        ],
      );
      assert.deepEqual(
        executedRuns.map((run) => [run.providerInstanceId, run.status]),
        [
          ["codex", "completed"],
          ["codex", "completed"],
          ["claudeAgent", "completed"],
        ],
      );
      assert.deepEqual(
        turns.map((turn) => [turn.driver, turn.text.includes("Prompt 4")]),
        [
          ["codex", false],
          ["codex", false],
          ["claudeAgent", true],
        ],
      );
      assert.include(turns[1]?.text ?? "", "Prompt 2");
      assert.include(turns[1]?.text ?? "", "Prompt 3");
      assert.lengthOf(projection.contextHandoffs, 1);
      assert.equal(projection.contextHandoffs[0]?.targetRunId, executedRuns[2]?.id);
      const handoffItem = projection.turnItems.find(
        (item) => item.type === "handoff" && item.runId === executedRuns[2]?.id,
      );
      assert.equal(
        handoffItem?.type === "handoff" ? handoffItem.contextHandoffId : null,
        projection.contextHandoffs[0]?.id,
      );
      const queuedUserItem = projection.turnItems.find(
        (item) => item.type === "user_message" && item.runId === executedRuns[2]?.id,
      );
      assert.isBelow(handoffItem?.ordinal ?? Infinity, queuedUserItem?.ordinal ?? -Infinity);
      assert.include(turns[2]?.text ?? "", "Codex current turn complete");
      assert.include(turns[2]?.text ?? "", "Codex combined queued turn complete");
      assert.notInclude(turns[2]?.text ?? "", "Codex first queued turn complete");
    }),
  );

  // regression: #20343 a handoff releases an idle previous session
  it.live.each([
    [
      "detaches the previous instance's session when a send hands off to another instance",
      { background: false, queued: false, sharedHistory: false },
    ],
    [
      "keeps Claude background work running when an immediate hand-off starts Codex",
      { background: true, queued: false, sharedHistory: false },
    ],
    [
      "refuses an immediate account switch while the replaced session still runs background work",
      { background: true, queued: false, sharedHistory: true },
    ],
    [
      "keeps a busy previous session running when a queued hand-off starts",
      { background: true, queued: true, sharedHistory: false },
    ],
    [
      "holds a queued account switch while the replaced session still runs background work",
      { background: true, queued: true, sharedHistory: true },
    ],
  ] as const)("%s", ([, { background, queued, sharedHistory }]) =>
    Effect.gen(function* () {
      const cwd = yield* checkpointWorkspace("handoff-releases-session");
      const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const backgroundWork = yield* Ref.make(background);
      const closedSessions = yield* Ref.make<ReadonlyArray<string>>([]);
      const firstStarted = yield* Deferred.make<void>();
      const releaseFirst = yield* Deferred.make<void>();
      const switchToCodex = background && !queued && !sharedHistory;
      const secondSelection: ModelSelection = switchToCodex
        ? CODEX_MODEL_SELECTION
        : {
            ...CLAUDE_MODEL_SELECTION,
            instanceId: ProviderInstanceId.make("claude-second-account"),
          };
      const adapters = [
        makeTestAdapter({
          instanceId: CLAUDE_MODEL_SELECTION.instanceId,
          driver: CLAUDE_DRIVER,
          capabilities: ClaudeProviderCapabilitiesV2,
          modelSelection: CLAUDE_MODEL_SELECTION,
          responseByRunOrdinal: { 1: "First account complete" },
          capturedTurns,
          backgroundWork,
          closedSessions,
          ...(queued ? { holdFirstTurn: firstStarted, releaseFirstTurn: releaseFirst } : {}),
        }),
        makeTestAdapter({
          instanceId: secondSelection.instanceId,
          driver: switchToCodex ? CODEX_DRIVER : CLAUDE_DRIVER,
          capabilities: switchToCodex ? CodexProviderCapabilitiesV2 : ClaudeProviderCapabilitiesV2,
          modelSelection: secondSelection,
          responseByRunOrdinal: { 2: "Second account complete" },
          capturedTurns,
        }),
      ];
      // Without a shared continuation key, each Claude instance owns its own native history.
      const layerRegistry = sharedHistory
        ? Layer.succeed(
            ProviderAdapterRegistry.ProviderAdapterRegistryV2,
            ProviderAdapterRegistry.ProviderAdapterRegistryV2.of({
              get: (instanceId) => {
                const adapter = adapters.find((candidate) => candidate.instanceId === instanceId);
                return adapter === undefined
                  ? Effect.fail(
                      new ProviderAdapterRegistry.ProviderAdapterRegistryLookupError({
                        instanceId,
                      }),
                    )
                  : Effect.succeed(adapter);
              },
              list: () => Effect.succeed(adapters.map((adapter) => adapter.instanceId)),
              getMetadata: () =>
                Effect.succeed({
                  driver: CLAUDE_DRIVER,
                  continuationKey: "claude:shared-native-account-history",
                  enabled: true,
                  capabilities: ClaudeProviderCapabilitiesV2,
                }),
            }),
          )
        : ProviderAdapterRegistry.layerFromAdapters(adapters);
      const handoffThreadId = ThreadId.make("thread:handoff-releases-session");
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const send = (ordinal: number, modelSelection: ModelSelection, attempt = "") =>
          orchestrator.dispatch({
            type: "message.dispatch",
            origin: { kind: "user" as const },
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make(`command:handoff-releases-session:${ordinal}${attempt}`),
            threadId: handoffThreadId,
            messageId: MessageId.make(`message:handoff-releases-session:${ordinal}${attempt}`),
            text: `Prompt ${ordinal}`,
            attachments: [],
            modelSelection,
            dispatchMode: { type: queued ? "queue_after_active" : "start_immediately" },
          });
        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("command:handoff-releases-session:create"),
          threadId: handoffThreadId,
          projectId: ProjectId.make("project:handoff-releases-session"),
          title: "Handoff releases session",
          modelSelection: CLAUDE_MODEL_SELECTION,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: cwd,
        });
        yield* send(1, CLAUDE_MODEL_SELECTION);

        if (queued) {
          yield* Deferred.await(firstStarted);
          yield* send(2, secondSelection);
          const queuedRunId = (yield* orchestrator.getThreadProjection(handoffThreadId)).runs[1]
            ?.id;
          assert.isDefined(queuedRunId);
          yield* Deferred.succeed(releaseFirst, undefined);
          yield* orchestrator.streamStoredEvents.pipe(
            Stream.filter(
              ({ event }) =>
                event.type === "run.updated" &&
                event.runId === queuedRunId &&
                (event.payload.queueHeld === true || event.payload.status === "completed"),
            ),
            Stream.runHead,
          );
          yield* worker.drain();
          const afterQueue = yield* orchestrator.getThreadProjection(handoffThreadId);
          const firstSession = afterQueue.providerSessions.find(
            (session) => session.providerInstanceId === CLAUDE_MODEL_SELECTION.instanceId,
          );
          // Detaching would end the background agents, so the busy session must stay up.
          assert.deepEqual(yield* Ref.get(closedSessions), []);
          assert.equal(firstSession?.status, "ready");
          if (!sharedHistory) {
            assert.deepEqual(
              afterQueue.runs.map((run) => [run.providerInstanceId, run.status]),
              [
                [CLAUDE_MODEL_SELECTION.instanceId, "completed"],
                [secondSelection.instanceId, "completed"],
              ],
            );
            return;
          }
          // Resuming the native thread beside the busy session would fork its history.
          assert.deepEqual(
            afterQueue.runs.map((run) => [run.status, run.queueHeld === true]),
            [
              ["completed", false],
              ["queued", true],
            ],
          );
          assert.lengthOf(yield* Ref.get(capturedTurns), 1);
          yield* Ref.set(backgroundWork, false);
          yield* orchestrator.dispatch({
            type: "queue.resume",
            commandId: CommandId.make("command:handoff-releases-session:resume"),
            threadId: handoffThreadId,
          });
          yield* worker.drain();
          const resumed = yield* waitForIdle(handoffThreadId);
          assert.deepEqual(
            resumed.runs.map((run) => [run.providerInstanceId, run.status]),
            [
              [CLAUDE_MODEL_SELECTION.instanceId, "completed"],
              [secondSelection.instanceId, "completed"],
            ],
          );
          assert.deepEqual(yield* Ref.get(closedSessions), [firstSession!.id]);
          return;
        }

        yield* worker.drain();
        const afterFirst = yield* waitForIdle(handoffThreadId);
        const firstSession = afterFirst.providerSessions.find(
          (session) => session.providerInstanceId === CLAUDE_MODEL_SELECTION.instanceId,
        );
        assert.equal(firstSession?.status, "ready");

        if (background && sharedHistory) {
          // Native subagents live only in the adapter's roster, so the projection's
          // pendingBackgroundTasks stays empty while the probe still reports work.
          assert.deepEqual(afterFirst.providerThreads[0]?.pendingBackgroundTasks ?? [], []);
          const refused = yield* send(2, secondSelection, ":refused").pipe(Effect.flip);
          assert.include(String(refused.cause), "still running background agents or commands");
          const unchanged = yield* orchestrator.getThreadProjection(handoffThreadId);
          assert.lengthOf(unchanged.runs, 1);
          assert.deepEqual(yield* Ref.get(closedSessions), []);
          assert.equal(unchanged.thread.providerInstanceId, CLAUDE_MODEL_SELECTION.instanceId);
          assert.deepEqual(
            unchanged.providerSessions.map((session) => [session.id, session.status]),
            [[firstSession!.id, "ready"]],
          );
          return;
        }

        yield* send(2, secondSelection);
        yield* worker.drain();
        const afterSecond = yield* waitForIdle(handoffThreadId);
        yield* worker.drain();
        const projection = yield* orchestrator.getThreadProjection(handoffThreadId);

        assert.deepEqual(
          projection.runs.map((run) => [run.providerInstanceId, run.status]),
          [
            [CLAUDE_MODEL_SELECTION.instanceId, "completed"],
            [secondSelection.instanceId, "completed"],
          ],
        );
        assert.lengthOf(afterSecond.contextHandoffs, 1);
        if (background) {
          assert.equal(
            projection.providerSessions.find((session) => session.id === firstSession!.id)?.status,
            "ready",
          );
          assert.deepEqual(yield* Ref.get(closedSessions), []);
          return;
        }
        assert.deepEqual(
          projection.providerSessions.map((session) => session.providerInstanceId),
          [secondSelection.instanceId],
        );
        // The detached event alone hides the session; the runtime must also close.
        assert.deepEqual(yield* Ref.get(closedSessions), [firstSession!.id]);
      }).pipe(
        Effect.provide(
          ProviderReplayHarness.layerWithRegistry(
            {
              name: "handoff-releases-session",
              runtimePolicyOverride: {
                cwd,
                approvalPolicy: "never",
                sandboxPolicy: {
                  type: "readOnly",
                  access: { type: "fullAccess" },
                  networkAccess: false,
                },
              },
            },
            layerRegistry,
          ),
        ),
      );
    }),
  );

  it.live.each(["change-folder", "rewind", "handoff"] as const)(
    "starts a fresh conversation after %s and refuses moves during native background work",
    (variant) =>
      Effect.scoped(
        Effect.gen(function* () {
          const cwd = yield* checkpointWorkspace("checkout-change-background-work");
          const nextCwd = yield* checkpointWorkspace("checkout-change-target");
          const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
          const backgroundWork = yield* Ref.make(true);
          const closedSessions = yield* Ref.make<ReadonlyArray<string>>([]);
          const threadId = ThreadId.make("thread:checkout-change-background-work");
          yield* Effect.gen(function* () {
            const orchestrator = yield* Orchestrator.OrchestratorV2;
            const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
            yield* orchestrator.dispatch({
              type: "thread.create",
              createdBy: "user",
              creationSource: "web",
              commandId: CommandId.make("command:checkout-change-background-work:create"),
              threadId,
              projectId: ProjectId.make("project:checkout-change-background-work"),
              title: "Checkout change with background work",
              modelSelection: CLAUDE_MODEL_SELECTION,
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
              commandId: CommandId.make("command:checkout-change-background-work:send"),
              threadId,
              messageId: MessageId.make("message:checkout-change-background-work"),
              text: "Start background agents",
              attachments: [],
              dispatchMode: { type: "start_immediately" },
            });
            yield* worker.drain();
            const idle = yield* waitForIdle(threadId);
            const session = idle.providerSessions[0]!;
            const select = (attempt: string) =>
              orchestrator.dispatch(
                variant === "handoff" && attempt === "accepted"
                  ? {
                      type: "thread.metadata.update",
                      commandId: CommandId.make(
                        `command:checkout-change-background-work:${attempt}`,
                      ),
                      threadId,
                      worktreePath: nextCwd,
                      branch: null,
                      workspaceChange: "agent-handoff",
                    }
                  : {
                      type: "thread.workspace.select",
                      commandId: CommandId.make(
                        `command:checkout-change-background-work:${attempt}`,
                      ),
                      threadId,
                      expected: { worktreePath: cwd, xwingEnvironmentId: null },
                      worktreePath: nextCwd,
                      branch: null,
                      developmentEnvironment: null,
                    },
              );

            const refused = yield* select("refused").pipe(Effect.flip);
            assert.instanceOf(refused, Orchestrator.OrchestratorWorkspaceSelectionRejectedError);
            assert.equal(refused.reason, "work-in-progress");
            yield* worker.drain();
            const unchanged = yield* orchestrator.getThreadProjection(threadId);
            assert.equal(unchanged.thread.worktreePath, cwd);
            assert.deepEqual(
              unchanged.providerSessions.map((candidate) => [candidate.id, candidate.status]),
              [[session.id, "ready"]],
            );
            assert.deepEqual(yield* Ref.get(closedSessions), []);

            yield* Ref.set(backgroundWork, false);
            if (variant === "rewind") {
              yield* orchestrator.dispatch({
                type: "message.dispatch",
                origin: { kind: "user" as const },
                createdBy: "user",
                creationSource: "web",
                commandId: CommandId.make("command:checkout-change-background-work:before-move"),
                threadId,
                messageId: MessageId.make("message:checkout-change-background-work:before-move"),
                text: "A later turn to rewind",
                attachments: [],
                dispatchMode: { type: "start_immediately" },
              });
              yield* worker.drain();
            }
            const beforeMove = yield* waitForIdle(threadId);
            assert.equal(beforeMove.runs.at(-1)?.status, "completed");
            yield* worker.drain();
            assert.deepEqual(
              beforeMove.providerSessions.map((entry) => [entry.id, entry.status]),
              [[session.id, "ready"]],
            );
            yield* select("accepted");
            yield* worker.drain();
            const moved = yield* orchestrator.getThreadProjection(threadId);
            assert.equal(moved.thread.worktreePath, nextCwd);
            if (variant !== "rewind")
              assert.deepEqual(yield* Ref.get(closedSessions), [session.id]);
            if (variant === "rewind") {
              const checkpoint = idle.checkpoints.find((entry) => entry.appRunOrdinal === 1)!;
              assert.isDefined(checkpoint);
              yield* orchestrator.dispatch({
                type: "checkpoint.rollback",
                commandId: CommandId.make("command:checkout-change-background-work:rewind"),
                threadId,
                checkpointId: checkpoint.id,
                scopeId: checkpoint.scopeId,
                restoreFiles: false,
              });
              yield* worker.drain();
              assert.isNull(
                (yield* orchestrator.getThreadProjection(threadId)).thread.rollbackFailure ?? null,
              );
            }
            yield* orchestrator.dispatch({
              type: "message.dispatch",
              origin: { kind: "user" as const },
              createdBy: "user",
              creationSource: "web",
              commandId: CommandId.make("command:checkout-change-background-work:next"),
              threadId,
              messageId: MessageId.make("message:checkout-change-background-work:next"),
              text: "What did we do before changing folder?",
              attachments: [],
              // Clients name a carry on every send; folder moves honor it too.
              contextCarry: { mode: "whole" },
              dispatchMode: { type: "start_immediately" },
            });
            yield* worker.drain();
            const continued = yield* waitForIdle(threadId);
            const turns = yield* Ref.get(capturedTurns);
            assert.notEqual(turns.at(-1)?.providerThreadId, turns[0]?.providerThreadId);
            assert.notEqual(turns.at(-1)?.nativeThreadId, turns[0]?.nativeThreadId);
            assert.equal(continued.providerSessions.at(-1)?.cwd, nextCwd);
            if (variant !== "rewind") {
              assert.lengthOf(continued.messages, 2);
              assert.equal(continued.contextHandoffs[0]?.strategy, "full_thread_summary");
              assert.deepEqual(continued.contextHandoffs[0]?.history?.carry, { mode: "whole" });
              assert.include(turns.at(-1)?.text, "Start background agents");
              assert.include(turns.at(-1)?.text, "Background agents started");
            }
          }).pipe(
            Effect.provide(
              ProviderReplayHarness.layerWithRegistry(
                {
                  name: "checkout-change-background-work",
                  runtimePolicyOverride: {
                    approvalPolicy: "never",
                    sandboxPolicy: {
                      type: "readOnly",
                      access: { type: "fullAccess" },
                      networkAccess: false,
                    },
                  },
                },
                ProviderAdapterRegistry.layerFromAdapters([
                  makeTestAdapter({
                    instanceId: CLAUDE_MODEL_SELECTION.instanceId,
                    driver: CLAUDE_DRIVER,
                    capabilities: ClaudeProviderCapabilitiesV2,
                    modelSelection: CLAUDE_MODEL_SELECTION,
                    responseByRunOrdinal: {
                      1: "Background agents started",
                      2: "Earlier context retained",
                    },
                    nativeThreadGeneration: yield* Ref.make(0),
                    capturedTurns,
                    backgroundWork,
                    closedSessions,
                  }),
                ]),
              ),
            ),
          );
        }),
      ),
  );

  // regression: #16000 thread setting changes must not end a Claude session's background work
  it.live.each([
    ["runtime mode", "runtime-mode"],
    ["worktree", "worktree"],
    ["provider instance", "instance"],
  ] as const)("keeps background work alive when the %s changes on an idle thread", ([, change]) =>
    Effect.gen(function* () {
      const cwd = yield* checkpointWorkspace(`settings-background-${change}`);
      const nextCwd = yield* checkpointWorkspace(`settings-background-${change}-next`);
      const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const backgroundWork = yield* Ref.make(false);
      const closedSessions = yield* Ref.make<ReadonlyArray<string>>([]);
      const secondSelection: ModelSelection = {
        ...CLAUDE_MODEL_SELECTION,
        instanceId: ProviderInstanceId.make("claude-second-account"),
      };
      const threadId = ThreadId.make(`thread:settings-background-${change}`);
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make(`command:settings-background-${change}:create`),
          threadId,
          projectId: ProjectId.make(`project:settings-background-${change}`),
          title: "Settings change with background work",
          modelSelection: CLAUDE_MODEL_SELECTION,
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
          commandId: CommandId.make(`command:settings-background-${change}:send`),
          threadId,
          messageId: MessageId.make(`message:settings-background-${change}:send`),
          text: "Start background work",
          attachments: [],
          modelSelection: CLAUDE_MODEL_SELECTION,
          dispatchMode: { type: "start_immediately" },
        });
        yield* worker.drain();
        const afterFirst = yield* waitForIdle(threadId);
        const session = afterFirst.providerSessions[0];
        assert.equal(session?.status, "ready");
        // The turn ended but a background subagent keeps running in the CLI process.
        yield* Ref.set(backgroundWork, true);

        const commandId = CommandId.make(`command:settings-background-${change}:change`);
        yield* orchestrator
          .dispatch(
            change === "runtime-mode"
              ? {
                  type: "thread.runtime-mode.set",
                  commandId,
                  threadId,
                  runtimeMode: "auto-accept-edits",
                }
              : change === "worktree"
                ? { type: "thread.metadata.update", commandId, threadId, worktreePath: nextCwd }
                : {
                    type: "thread.model-selection.set",
                    commandId,
                    threadId,
                    modelSelection: secondSelection,
                  },
          )
          .pipe(Effect.ignore);
        yield* worker.drain();

        const projection = yield* orchestrator.getThreadProjection(threadId);
        // Refusing or deferring are both fine; closing the busy process is not.
        assert.deepEqual(yield* Ref.get(closedSessions), []);
        assert.deepEqual(
          projection.providerSessions.map((candidate) => [candidate.id, candidate.status]),
          [[session!.id, "ready"]],
        );
      }).pipe(
        Effect.provide(
          ProviderReplayHarness.layerWithRegistry(
            {
              name: `settings-background-${change}`,
              runtimePolicyOverride: {
                cwd,
                approvalPolicy: "never",
                sandboxPolicy: {
                  type: "readOnly",
                  access: { type: "fullAccess" },
                  networkAccess: false,
                },
              },
            },
            ProviderAdapterRegistry.layerFromAdapters([
              makeTestAdapter({
                instanceId: CLAUDE_MODEL_SELECTION.instanceId,
                driver: CLAUDE_DRIVER,
                capabilities: ClaudeProviderCapabilitiesV2,
                modelSelection: CLAUDE_MODEL_SELECTION,
                responseByRunOrdinal: { 1: "Background work started" },
                capturedTurns,
                backgroundWork,
                closedSessions,
              }),
              makeTestAdapter({
                instanceId: secondSelection.instanceId,
                driver: CLAUDE_DRIVER,
                capabilities: ClaudeProviderCapabilitiesV2,
                modelSelection: secondSelection,
                responseByRunOrdinal: {},
                capturedTurns,
              }),
            ]),
          ),
        ),
      );
    }),
  );

  it.live(
    "restarts a running Claude turn when thread.runtime-mode.set narrows the mode, reopening the session",
    () =>
      Effect.gen(function* () {
        const cwd = yield* checkpointWorkspace("mode-change-mid-turn");
        const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const closedSessions = yield* Ref.make<ReadonlyArray<string>>([]);
        const started = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const threadId = ThreadId.make("thread:mode-change-mid-turn");
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const send = (ordinal: number) =>
            orchestrator.dispatch({
              type: "message.dispatch",
              origin: { kind: "user" as const },
              createdBy: "user",
              creationSource: "web",
              commandId: CommandId.make(`command:mode-change-mid-turn:send:${ordinal}`),
              threadId,
              messageId: MessageId.make(`message:mode-change-mid-turn:${ordinal}`),
              text: `Prompt ${ordinal}`,
              attachments: [],
              modelSelection: CLAUDE_MODEL_SELECTION,
              dispatchMode: { type: "start_immediately" },
            });
          yield* orchestrator.dispatch({
            type: "thread.create",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make("command:mode-change-mid-turn:create"),
            threadId,
            projectId: ProjectId.make("project:mode-change-mid-turn"),
            title: "Mode change mid-turn",
            modelSelection: CLAUDE_MODEL_SELECTION,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: cwd,
          });
          yield* send(1);
          yield* Deferred.await(started);
          yield* orchestrator.dispatch({
            type: "thread.runtime-mode.set",
            commandId: CommandId.make("command:mode-change-mid-turn:mode"),
            threadId,
            runtimeMode: "approval-required",
          });
          yield* Deferred.succeed(release, undefined);
          yield* worker.drain();
          const afterRestart = yield* waitForIdle(threadId);
          assert.deepEqual(
            afterRestart.runs.map((run) => [run.status, run.runtimeMode]),
            [
              ["interrupted", "full-access"],
              ["completed", "approval-required"],
            ],
          );
          // Claude cannot switch modes in place, so the continuation starts on a reopened session.
          const continuation = (yield* Ref.get(capturedTurns)).at(-1);
          assert.equal(continuation?.runtimeMode, "approval-required");
          assert.equal(continuation?.closedSessionsAtStart, 1);
        }).pipe(
          Effect.provide(
            ProviderReplayHarness.layerWithRegistry(
              { name: "mode-change-mid-turn", runtimePolicyOverride: { cwd } },
              ProviderAdapterRegistry.layerFromAdapters([
                makeTestAdapter({
                  instanceId: CLAUDE_MODEL_SELECTION.instanceId,
                  driver: CLAUDE_DRIVER,
                  capabilities: ClaudeProviderCapabilitiesV2,
                  modelSelection: CLAUDE_MODEL_SELECTION,
                  responseByRunOrdinal: { 1: "First done", 2: "Restarted under supervised" },
                  capturedTurns,
                  closedSessions,
                  holdFirstTurn: started,
                  releaseFirstTurn: release,
                }),
              ]),
            ),
          ),
        );
      }),
  );

  // regression: a session kept by a queued hand-off is probed when a later change detaches it
  it.live(
    "refuses a later instance change while a retained hand-off session runs background work",
    () =>
      Effect.gen(function* () {
        const cwd = yield* checkpointWorkspace("retained-session-background");
        const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const codexBackgroundWork = yield* Ref.make(true);
        const firstStarted = yield* Deferred.make<void>();
        const releaseFirst = yield* Deferred.make<void>();
        const threadId = ThreadId.make("thread:retained-session-background");
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const send = (ordinal: number, modelSelection: ModelSelection) =>
            orchestrator.dispatch({
              type: "message.dispatch",
              origin: { kind: "user" as const },
              createdBy: "user",
              creationSource: "web",
              commandId: CommandId.make(`command:retained-session-background:${ordinal}`),
              threadId,
              messageId: MessageId.make(`message:retained-session-background:${ordinal}`),
              text: `Prompt ${ordinal}`,
              attachments: [],
              modelSelection,
              dispatchMode: { type: "queue_after_active" },
            });
          const selectGrok = (attempt: string) =>
            orchestrator.dispatch({
              type: "thread.model-selection.set",
              commandId: CommandId.make(`command:retained-session-background:select:${attempt}`),
              threadId,
              modelSelection: GROK_MODEL_SELECTION,
            });
          yield* orchestrator.dispatch({
            type: "thread.create",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make("command:retained-session-background:create"),
            threadId,
            projectId: ProjectId.make("project:retained-session-background"),
            title: "Retained session with background work",
            modelSelection: CODEX_MODEL_SELECTION,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: cwd,
          });
          yield* send(1, CODEX_MODEL_SELECTION);
          yield* Deferred.await(firstStarted);
          yield* send(2, CLAUDE_MODEL_SELECTION);
          yield* Deferred.succeed(releaseFirst, undefined);
          yield* worker.drain();
          const afterHandoff = yield* waitForIdle(threadId);
          assert.deepEqual(
            afterHandoff.runs.map((run) => [run.providerInstanceId, run.status]),
            [
              [CODEX_MODEL_SELECTION.instanceId, "completed"],
              [CLAUDE_MODEL_SELECTION.instanceId, "completed"],
            ],
          );
          // The queued hand-off kept the busy Codex session attached.
          const codexSession = afterHandoff.providerSessions.find(
            (session) => session.providerInstanceId === CODEX_MODEL_SELECTION.instanceId,
          );
          assert.equal(codexSession?.status, "ready");

          const refused = yield* selectGrok("busy").pipe(Effect.flip);
          assert.include(String(refused.cause), "still running background agents or commands");
          yield* worker.drain();
          const unchanged = yield* orchestrator.getThreadProjection(threadId);
          assert.equal(unchanged.thread.providerInstanceId, CLAUDE_MODEL_SELECTION.instanceId);
          assert.include(
            unchanged.providerSessions.map((session) => session.id),
            codexSession!.id,
          );

          yield* Ref.set(codexBackgroundWork, false);
          yield* selectGrok("idle");
          yield* worker.drain();
          const switched = yield* orchestrator.getThreadProjection(threadId);
          assert.equal(switched.thread.providerInstanceId, GROK_MODEL_SELECTION.instanceId);
          assert.notInclude(
            switched.providerSessions.map((session) => session.id),
            codexSession!.id,
          );
        }).pipe(
          Effect.provide(
            ProviderReplayHarness.layerWithRegistry(
              {
                name: "retained-session-background",
                runtimePolicyOverride: {
                  cwd,
                  approvalPolicy: "never",
                  sandboxPolicy: {
                    type: "readOnly",
                    access: { type: "fullAccess" },
                    networkAccess: false,
                  },
                },
              },
              ProviderAdapterRegistry.layerFromAdapters([
                makeTestAdapter({
                  instanceId: CODEX_MODEL_SELECTION.instanceId,
                  driver: CODEX_DRIVER,
                  capabilities: CodexProviderCapabilitiesV2,
                  modelSelection: CODEX_MODEL_SELECTION,
                  responseByRunOrdinal: { 1: "Codex started background work" },
                  capturedTurns,
                  pendingBackgroundWork: codexBackgroundWork,
                  holdFirstTurn: firstStarted,
                  releaseFirstTurn: releaseFirst,
                }),
                makeTestAdapter({
                  instanceId: CLAUDE_MODEL_SELECTION.instanceId,
                  driver: CLAUDE_DRIVER,
                  capabilities: ClaudeProviderCapabilitiesV2,
                  modelSelection: CLAUDE_MODEL_SELECTION,
                  responseByRunOrdinal: { 2: "Claude complete" },
                  capturedTurns,
                }),
                makeTestAdapter({
                  instanceId: GROK_MODEL_SELECTION.instanceId,
                  driver: GROK_DRIVER,
                  capabilities: AcpProviderCapabilitiesV2,
                  modelSelection: GROK_MODEL_SELECTION,
                  responseByRunOrdinal: {},
                  capturedTurns,
                }),
              ]),
            ),
          ),
        );
      }),
  );

  it.live.each(["immediately", "behind a running turn"] as const)(
    "starts a fresh provider session %s and never hands earlier runs to a later provider",
    (variant) =>
      Effect.gen(function* () {
        const queued = variant !== "immediately";
        const key = queued ? "queued" : "immediate";
        const cwd = yield* checkpointWorkspace(`fresh-context-${key}`);
        const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const closedSessions = yield* Ref.make<ReadonlyArray<string>>([]);
        const backgroundWork = yield* Ref.make(queued);
        const started = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
          makeTestAdapter({
            instanceId: CLAUDE_MODEL_SELECTION.instanceId,
            driver: CLAUDE_DRIVER,
            capabilities: ClaudeProviderCapabilitiesV2,
            modelSelection: CLAUDE_MODEL_SELECTION,
            responseByRunOrdinal: {},
            capturedTurns,
            closedSessions,
            backgroundWork,
            nativeThreadGeneration: yield* Ref.make(0),
            ...(queued
              ? { holdFirstTurn: started, releaseFirstTurn: release, holdRunOrdinal: 2 }
              : {}),
          }),
          makeTestAdapter({
            instanceId: CODEX_MODEL_SELECTION.instanceId,
            driver: CODEX_DRIVER,
            capabilities: CodexProviderCapabilitiesV2,
            modelSelection: CODEX_MODEL_SELECTION,
            responseByRunOrdinal: {},
            capturedTurns,
          }),
        ]);
        const freshThreadId = ThreadId.make(`thread:fresh-context:${key}`);
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const send = (
            name: string,
            modelSelection: ModelSelection,
            options: { readonly freshContext?: boolean } = {},
          ) =>
            orchestrator.dispatch({
              type: "message.dispatch",
              origin: { kind: "user" as const },
              createdBy: "user",
              creationSource: "web",
              commandId: CommandId.make(`command:fresh-context:${key}:${name}`),
              threadId: freshThreadId,
              messageId: MessageId.make(`message:fresh-context:${key}:${name}`),
              text: `Prompt ${name}`,
              attachments: [],
              modelSelection,
              ...options,
              // A fresh send must never steer the running turn.
              deliveryIntent: "auto",
              dispatchMode: { type: "start_immediately" },
            });
          yield* orchestrator.dispatch({
            type: "thread.create",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make(`command:fresh-context:${key}:create`),
            threadId: freshThreadId,
            projectId: ProjectId.make(`project:fresh-context:${key}`),
            title: "Fresh context",
            modelSelection: CLAUDE_MODEL_SELECTION,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: cwd,
          });
          // Codex keeps a native thread from before the fresh run that must not resume.
          yield* send("zero", CODEX_MODEL_SELECTION);
          yield* worker.drain();
          yield* waitForIdle(freshThreadId);
          yield* send("alpha", CLAUDE_MODEL_SELECTION);
          if (queued) {
            yield* Deferred.await(started);
            yield* worker.drain();
          } else {
            yield* worker.drain();
            yield* waitForIdle(freshThreadId);
          }
          const firstSession = (yield* orchestrator.getThreadProjection(
            freshThreadId,
          )).providerSessions.find(
            (session) => session.providerInstanceId === CLAUDE_MODEL_SELECTION.instanceId,
          )!;
          yield* send("beta", CLAUDE_MODEL_SELECTION, { freshContext: true });
          if (queued) {
            // Queued before the fresh run started, so it is bound to the old conversation.
            yield* send("gamma", CLAUDE_MODEL_SELECTION);
            const waiting = yield* orchestrator.getThreadProjection(freshThreadId);
            assert.deepEqual(
              waiting.runs.map((run) => run.status),
              ["completed", "running", "queued", "queued"],
            );
            // Steering would send it into the conversation it is meant to leave.
            const promoted = yield* orchestrator
              .dispatch({
                type: "queued-message.promote-to-steer",
                commandId: CommandId.make(`command:fresh-context:${key}:promote`),
                threadId: freshThreadId,
                queuedRunId: waiting.runs.find((run) => run.freshContext === true)!.id,
                targetRunId: waiting.runs.find((run) => run.status === "running")!.id,
              })
              .pipe(Effect.flip);
            assert.instanceOf(promoted, Orchestrator.OrchestratorDispatchError);
            assert.include(String(promoted.cause), "fresh session");
            yield* Deferred.succeed(release, undefined);
          }
          yield* worker.drain();
          yield* waitForIdle(freshThreadId);
          // Claude hosts one native thread per session, so the old one is closed. A busy one
          // left running would wake on its background work outside the new conversation.
          assert.deepEqual(yield* Ref.get(closedSessions), [firstSession.id]);
          yield* Ref.set(backgroundWork, false);
          yield* send("delta", CODEX_MODEL_SELECTION);
          yield* worker.drain();
          yield* waitForIdle(freshThreadId);
          yield* worker.drain();
          const projection = yield* orchestrator.getThreadProjection(freshThreadId);
          const turns = yield* Ref.get(capturedTurns);
          const turnFor = (name: string) =>
            turns.find((turn) => turn.text.endsWith(`Prompt ${name}`))!;

          const freshRun = projection.runs.find(
            (run) => run.userMessageId === `message:fresh-context:${key}:beta`,
          )!;
          assert.isTrue(freshRun.freshContext);
          assert.equal(freshRun.contextHandoffId, null);
          assert.isTrue(
            projection.turnItems.some(
              (item) =>
                item.type === "user_message" &&
                item.messageId === freshRun.userMessageId &&
                item.freshContext === true,
            ),
          );
          assert.notEqual(turnFor("beta").providerThreadId, turnFor("alpha").providerThreadId);
          assert.notEqual(turnFor("beta").nativeThreadId, turnFor("alpha").nativeThreadId);
          assert.equal(turnFor("beta").text, "Prompt beta");
          if (queued) {
            assert.equal(turnFor("gamma").providerThreadId, turnFor("beta").providerThreadId);
          }
          const codexTurn = turnFor("delta");
          assert.notEqual(codexTurn.providerThreadId, turnFor("zero").providerThreadId);
          assert.include(codexTurn.text, "Prompt beta");
          assert.notInclude(codexTurn.text, "Prompt alpha");
          assert.notInclude(codexTurn.text, "Prompt zero");
          assert.equal(projection.contextHandoffs.at(-1)!.coveredRunOrdinals.from, 3);
        }).pipe(
          Effect.provide(
            ProviderReplayHarness.layerWithRegistry(
              {
                name: `fresh-context-${key}`,
                runtimePolicyOverride: {
                  cwd,
                  approvalPolicy: "never",
                  sandboxPolicy: {
                    type: "readOnly",
                    access: { type: "fullAccess" },
                    networkAccess: false,
                  },
                },
              },
              layerRegistry,
            ),
          ),
        );
      }),
  );

  it.live.each([
    {
      name: "Codex",
      driver: CODEX_DRIVER,
      capabilities: CodexProviderCapabilitiesV2,
      modelSelection: CODEX_MODEL_SELECTION,
    },
    {
      name: "Claude",
      driver: CLAUDE_DRIVER,
      capabilities: ClaudeProviderCapabilitiesV2,
      modelSelection: CLAUDE_MODEL_SELECTION,
    },
  ])(
    "splits $name native conversation history through a selected reply before either branch sends",
    ({ driver, capabilities, modelSelection }) =>
      Effect.gen(function* () {
        const cwd = yield* checkpointWorkspace("reply-rewind");
        const fileSystem = yield* FileSystem.FileSystem;
        const workspaceFile = `${cwd}/rewind-test.txt`;
        const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const forkRequests = yield* Ref.make<
          ReadonlyArray<ProviderAdapter.ProviderAdapterV2ForkThreadInput>
        >([]);
        const failPrefixFork = yield* Ref.make(true);
        const registry = ProviderAdapterRegistry.layerFromAdapters([
          makeTestAdapter({
            instanceId: modelSelection.instanceId,
            driver: driver,
            capabilities: capabilities,
            modelSelection: modelSelection,
            responseByRunOrdinal: {},
            capturedTurns,
            forkThread: (input) =>
              Effect.gen(function* () {
                const index = yield* Ref.getAndUpdate(forkRequests, (requests) => [
                  ...requests,
                  input,
                ]);
                if (input.providerTurnId && (yield* Ref.get(failPrefixFork))) {
                  return yield* unimplemented(driver, "native prefix fork failed");
                }
                const nativeId = `native-split:${index.length}`;
                return {
                  ...input.sourceProviderThread,
                  appThreadId: input.targetThreadId,
                  id: ProviderThreadId.make(nativeId),
                  nativeThreadRef: { driver: driver, nativeId, strength: "strong" },
                  nativeConversationHeadRef: null,
                  firstRunOrdinal: null,
                  lastRunOrdinal: null,
                  handoffIds: [],
                  contextUsage: null,
                  forkedFrom: { providerThreadId: input.sourceProviderThread.id },
                };
              }),
          }),
        ]);
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const root = ThreadId.make("thread:reply-rewind");
          const archive = ThreadId.make("thread:reply-rewind-archive");
          const priorFork = ThreadId.make("thread:reply-rewind-ordinary-fork");
          const send = (threadId: ThreadId, text: string) =>
            Effect.gen(function* () {
              yield* orchestrator.dispatch({
                type: "message.dispatch",
                commandId: CommandId.make(`reply-rewind:send:${text}`),
                origin: { kind: "user" },
                createdBy: "user",
                creationSource: "web",
                threadId,
                messageId: MessageId.make(`reply-rewind:message:${text}`),
                text,
                attachments: [],
                modelSelection: modelSelection,
                deliveryIntent: "auto",
                dispatchMode: { type: "start_immediately" },
              });
              yield* worker.drain();
              yield* waitForIdle(threadId);
            });
          const messages = (threadId: ThreadId) =>
            orchestrator
              .getTimelinePage(threadId, { view: "messages", limit: 20 })
              .pipe(
                Effect.map((page) =>
                  page.items.flatMap(({ item }) =>
                    item.type === "assistant_message" || item.type === "user_message"
                      ? [item.text]
                      : [],
                  ),
                ),
              );

          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make("reply-rewind:create"),
            createdBy: "user",
            creationSource: "web",
            threadId: root,
            projectId,
            title: "Reply rewind",
            modelSelection: modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: cwd,
          });
          yield* send(root, "keep this prefix");
          yield* send(root, "move this later turn");
          yield* fileSystem.writeFileString(workspaceFile, "Keep this edit through the split.");
          const before = yield* orchestrator.getThreadProjection(root);
          const replies = before.visibleTurnItems.flatMap(({ item }) =>
            item.type === "assistant_message" ? [item] : [],
          );
          assert.lengthOf(replies, 2);
          const boundaryRun = before.runs[0]!;
          const activeBefore = before.thread.activeProviderThreadId;
          const rewind = (commandId: string, messageId = replies[0]!.messageId) =>
            orchestrator.dispatch({
              type: "thread.fork",
              commandId: CommandId.make(commandId),
              createdBy: "user",
              creationSource: "web",
              sourceThreadId: root,
              targetThreadId: archive,
              sourcePoint: { type: "rewind_to_reply", runId: boundaryRun.id, messageId },
              sideChat: true,
            });

          yield* orchestrator.dispatch({
            type: "thread.fork",
            commandId: CommandId.make("reply-rewind:ordinary-fork"),
            createdBy: "user",
            creationSource: "web",
            sourceThreadId: root,
            targetThreadId: priorFork,
            sourcePoint: { type: "run", runId: before.runs[1]!.id },
          });

          assert.isTrue(
            yield* rewind("reply-rewind:wrong-reply", replies[1]!.messageId).pipe(Effect.isFailure),
          );
          assert.lengthOf(yield* Ref.get(forkRequests), 0);
          const eventSink = yield* EventSink.EventSinkV2;
          const originalBoundary = before.providerTurns.find(
            (turn) => turn.id === replies[0]!.providerTurnId,
          )!;
          const laterNativeTurn = {
            ...originalBoundary,
            id: ProviderTurnId.make("reply-rewind:later-native-turn"),
            ordinal: before.providerTurns.at(-1)!.ordinal + 1,
            nativeTurnRef: {
              driver: driver,
              nativeId: "later-native-turn",
              strength: "strong" as const,
            },
          };
          const updateLaterNativeTurn = (
            runAttemptId: typeof boundaryRun.activeAttemptId,
            event: string,
          ) =>
            Effect.gen(function* () {
              const now = yield* DateTime.now;
              yield* eventSink.write({
                events: [
                  {
                    id: EventId.make(`reply-rewind:${event}`),
                    type: "provider-turn.updated",
                    threadId: root,
                    runId: boundaryRun.id,
                    driver: driver,
                    providerInstanceId: modelSelection.instanceId,
                    occurredAt: now,
                    payload: { ...laterNativeTurn, runAttemptId },
                  },
                ],
              });
            });
          yield* updateLaterNativeTurn(boundaryRun.activeAttemptId, "later-turn-without-reply");
          assert.isTrue(yield* rewind("reply-rewind:wrong-provider-turn").pipe(Effect.isFailure));
          assert.lengthOf(yield* Ref.get(forkRequests), 0);
          yield* updateLaterNativeTurn(null, "unlink-later-turn");
          assert.isTrue(yield* rewind("reply-rewind:failed").pipe(Effect.isFailure));
          assert.lengthOf(yield* Ref.get(forkRequests), 1);
          assert.equal(
            (yield* orchestrator.getThreadProjection(root)).thread.activeProviderThreadId,
            activeBefore,
          );
          assert.isTrue(yield* orchestrator.getThreadProjection(archive).pipe(Effect.isFailure));
          assert.include(yield* messages(root), "move this later turn");

          yield* Ref.set(failPrefixFork, false);
          yield* rewind("reply-rewind:succeeded");
          const main = yield* orchestrator.getThreadProjection(root);
          const branch = yield* orchestrator.getThreadProjection(archive);
          assert.deepEqual(main.checkpoints, before.checkpoints);
          assert.equal(
            yield* fileSystem.readFileString(workspaceFile),
            "Keep this edit through the split.",
          );
          assert.notEqual(main.thread.activeProviderThreadId, activeBefore);
          // A Claude fork already ends at the reply; pinning the source turn id would resume at a missing message.
          assert.deepEqual(
            main.providerThreads.find((thread) => thread.id === main.thread.activeProviderThreadId)
              ?.nativeConversationHeadRef,
            driver === CODEX_DRIVER ? originalBoundary.nativeTurnRef : null,
          );
          assert.deepEqual(yield* messages(root), ["keep this prefix", replies[0]!.text]);
          for (const id of [archive, priorFork]) {
            assert.deepEqual(yield* messages(id), [
              "keep this prefix",
              replies[0]!.text,
              "move this later turn",
              replies[1]!.text,
            ]);
          }
          assert.equal(branch.thread.lineage.contextArchive?.splitAfterRunOrdinal, 1);
          const [, prefixFork, fullFork] = yield* Ref.get(forkRequests);
          assert.isUndefined(fullFork?.providerTurnId);
          assert.equal(prefixFork?.providerTurnId, replies[0]!.providerTurnId);
          assert.isTrue(prefixFork?.verifyTurnBoundary);
          assert.equal(prefixFork?.sourceProviderThread.id, activeBefore);

          yield* send(root, "continue main");
          yield* send(archive, "continue archive");
          const continuations = (yield* Ref.get(capturedTurns)).slice(-2);
          assert.deepEqual(
            continuations.map(({ threadId, providerThreadId, text }) => [
              threadId,
              providerThreadId,
              text,
            ]),
            [
              [root, main.thread.activeProviderThreadId, "continue main"],
              [archive, branch.thread.activeProviderThreadId, "continue archive"],
            ],
          );
          yield* send(priorFork, "continue prior fork");
          const priorForkRequest = (yield* Ref.get(forkRequests)).at(-1);
          assert.equal(priorForkRequest?.providerTurnId, replies[1]!.providerTurnId);
          assert.equal(priorForkRequest?.sourceProviderThread.id, activeBefore);
        }).pipe(
          Effect.provide(
            ProviderReplayHarness.layerWithRegistry(
              {
                name: "reply-rewind",
                runtimePolicyOverride: {
                  cwd,
                  approvalPolicy: "never",
                  sandboxPolicy: {
                    type: "readOnly",
                    access: { type: "fullAccess" },
                    networkAccess: false,
                  },
                },
              },
              registry,
            ),
          ),
        );
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live("rewinds provider context and exposes each finished range before an archive sends", () =>
    Effect.gen(function* () {
      const cwd = yield* checkpointWorkspace("context-rewind");
      const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const failResumeOnce = yield* Ref.make(false);
      const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
        makeTestAdapter({
          instanceId: CLAUDE_MODEL_SELECTION.instanceId,
          driver: CLAUDE_DRIVER,
          capabilities: ClaudeProviderCapabilitiesV2,
          modelSelection: CLAUDE_MODEL_SELECTION,
          responseByRunOrdinal: {},
          capturedTurns,
          forkThread: (input) =>
            input.targetThreadId.startsWith("thread:archive-native-child:")
              ? Effect.succeed({
                  ...input.sourceProviderThread,
                  appThreadId: input.targetThreadId,
                  id: ProviderThreadId.make(`native:${input.targetThreadId}`),
                  nativeThreadRef: {
                    ...input.sourceProviderThread.nativeThreadRef!,
                    nativeId: `native:${input.targetThreadId}`,
                    strength: "strong" as const,
                  },
                  nativeConversationHeadRef: null,
                  forkedFrom: { providerThreadId: input.sourceProviderThread.id },
                })
              : unimplemented(input.sourceProviderThread.driver, "native fork unavailable"),
          failResumeOnce,
          nativeThreadGeneration: yield* Ref.make(0),
        }),
        makeTestAdapter({
          instanceId: CODEX_MODEL_SELECTION.instanceId,
          driver: CODEX_DRIVER,
          capabilities: CodexProviderCapabilitiesV2,
          modelSelection: CODEX_MODEL_SELECTION,
          responseByRunOrdinal: {},
          capturedTurns,
          forkThread: (input) =>
            input.targetThreadId.startsWith("thread:archive-native-child:")
              ? Effect.succeed({
                  ...input.sourceProviderThread,
                  appThreadId: input.targetThreadId,
                  id: ProviderThreadId.make(`native:${input.targetThreadId}`),
                  nativeThreadRef: {
                    ...input.sourceProviderThread.nativeThreadRef!,
                    nativeId: `native:${input.targetThreadId}`,
                    strength: "strong" as const,
                  },
                  nativeConversationHeadRef: null,
                  forkedFrom: { providerThreadId: input.sourceProviderThread.id },
                })
              : unimplemented(input.sourceProviderThread.driver, "native fork unavailable"),
          nativeThreadGeneration: yield* Ref.make(0),
        }),
      ]);
      const root = ThreadId.make("thread:rewind-root");
      const archive = ThreadId.make("thread:rewind-archive");
      const nextArchive = ThreadId.make("thread:rewind-next-archive");
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const read = (id = root) => orchestrator.getThreadProjection(id);
        const send = (id: ThreadId, text: string, modelSelection = CLAUDE_MODEL_SELECTION) =>
          Effect.gen(function* () {
            yield* orchestrator.dispatch({
              type: "message.dispatch",
              origin: { kind: "user" },
              createdBy: "user",
              creationSource: "web",
              commandId: CommandId.make(`rewind:send:${text}`),
              threadId: id,
              messageId: MessageId.make(`rewind:message:${text}`),
              text,
              attachments: [],
              modelSelection,
              deliveryIntent: "auto",
              dispatchMode: { type: "start_immediately" },
            });
            yield* worker.drain();
            yield* waitForIdle(id);
          });
        const rewind = (
          runId: OrchestrationV2ThreadProjection["runs"][number]["id"],
          id: ThreadId,
          sourceThreadId = root,
        ) =>
          orchestrator.dispatch({
            type: "thread.fork",
            commandId: CommandId.make(`rewind:${runId}:${id}`),
            createdBy: "user",
            creationSource: "web",
            sourceThreadId,
            targetThreadId: id,
            sourcePoint: { type: "rewind", runId },
            sideChat: true,
          });
        const fork = (
          id: ThreadId,
          options: Partial<
            Pick<
              Extract<OrchestrationV2Command, { type: "thread.fork" }>,
              "sourceThreadId" | "sourcePoint" | "sideChat"
            >
          > = {},
        ) =>
          orchestrator.dispatch({
            type: "thread.fork",
            commandId: CommandId.make(`rewind:fork:${id}`),
            createdBy: "user",
            creationSource: "web",
            sourceThreadId: root,
            targetThreadId: id,
            sourcePoint: { type: "latest_stable" },
            sideChat: true,
            ...options,
          });
        const detach = (id: ThreadId) =>
          Effect.gen(function* () {
            const projection = yield* read(id);
            const providerThread = projection.providerThreads.find(
              (thread) => thread.id === projection.thread.activeProviderThreadId,
            );
            assert.exists(providerThread?.providerSessionId);
            yield* orchestrator.dispatch({
              type: "provider-session.detach",
              commandId: CommandId.make(`rewind:detach:${id}`),
              threadId: id,
              providerSessionId: providerThread!.providerSessionId!,
            });
            yield* worker.drain();
          });
        const messages = (id: ThreadId) =>
          orchestrator
            .getTimelinePage(id, { view: "messages", limit: 20 })
            .pipe(
              Effect.map((page) =>
                page.items.flatMap(({ item }) => (item.type === "user_message" ? [item.text] : [])),
              ),
            );

        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("rewind:create"),
          threadId: root,
          projectId,
          title: "Context rewind",
          modelSelection: CLAUDE_MODEL_SELECTION,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: cwd,
        });
        for (const selection of [CODEX_MODEL_SELECTION, CLAUDE_MODEL_SELECTION]) {
          const nativeSource = ThreadId.make(`thread:archive-native:${selection.instanceId}`);
          const nativeArchive = ThreadId.make(
            `thread:archive-native-child:${selection.instanceId}`,
          );
          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make(`archive-native-create:${selection.instanceId}`),
            threadId: nativeSource,
            projectId,
            title: "Native archive",
            modelSelection: selection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: cwd,
            createdBy: "user",
            creationSource: "web",
          });
          yield* send(nativeSource, `native archive source ${selection.instanceId}`, selection);
          const ordinaryBefore = yield* read(nativeSource);
          const sharedSession = ordinaryBefore.providerSessions[0]!;
          yield* (yield* EventSink.EventSinkV2).write({
            events: [
              {
                id: EventId.make(`foreign-session-cwd:${selection.instanceId}`),
                type: "provider-session.updated",
                threadId: nativeSource,
                occurredAt: yield* DateTime.now,
                payload: { ...sharedSession, cwd: `${cwd}/another-project` },
              },
            ],
          });
          yield* send(nativeSource, `ordinary continuation ${selection.instanceId}`, selection);
          const ordinaryAfter = yield* read(nativeSource);
          assert.equal(
            ordinaryAfter.thread.activeProviderThreadId,
            ordinaryBefore.thread.activeProviderThreadId,
          );
          assert.isFalse(ordinaryAfter.turnItems.some((item) => item.type === "handoff"));
          yield* rewind((yield* read(nativeSource)).runs.at(-1)!.id, nativeArchive, nativeSource);
          yield* send(
            nativeArchive,
            `native archive continuation ${selection.instanceId}`,
            selection,
          );
          const archived = yield* read(nativeArchive);
          assert.equal(archived.contextTransfers[0]?.resolution?.strategy, "native_fork");
          const captured = (yield* Ref.get(capturedTurns)).find(({ text }) =>
            text.endsWith(`native archive continuation ${selection.instanceId}`),
          );
          assert.equal(captured?.text, `native archive continuation ${selection.instanceId}`);
        }
        yield* send(root, "archived Codex history", CODEX_MODEL_SELECTION);
        yield* send(root, "archived Claude history");
        const before = yield* read();
        const stale = ThreadId.make("thread:rewind-stale");
        const error = yield* rewind(before.runs[0]!.id, stale).pipe(Effect.flip);
        assert.instanceOf(error, Orchestrator.OrchestratorDispatchError);
        assert.isUndefined((yield* read()).thread.contextRewind);
        assert.isTrue(yield* read(stale).pipe(Effect.isFailure));

        yield* rewind(before.runs[1]!.id, archive);
        assert.equal(
          (yield* orchestrator.getThreadShell(root))?.contextRewind?.archiveThreadId,
          archive,
        );
        assert.deepEqual((yield* orchestrator.getThreadShell(archive))?.lineage.contextArchive, {
          fromRunOrdinal: 1,
          throughRunOrdinal: 2,
        });
        assert.deepEqual((yield* read()).checkpoints, before.checkpoints);
        assert.deepEqual(yield* messages(archive), [
          "archived Codex history",
          "archived Claude history",
        ]);
        assert.deepEqual((yield* read(archive)).runs, []);
        yield* orchestrator.dispatch({
          type: "thread.delete",
          commandId: CommandId.make("rewind:close-archive"),
          threadId: archive,
          onlyIfUnused: true,
        });
        assert.isNull((yield* read(archive)).thread.deletedAt);
        yield* send(archive, "continue archived history");
        yield* detach(archive);
        yield* Ref.set(failResumeOnce, true);
        yield* send(archive, "recover archive conversation");
        const oldProvider = before.providerThreads.find(
          (thread) => thread.id === before.thread.activeProviderThreadId,
        )!;
        yield* (yield* EventSink.EventSinkV2).write({
          events: [
            {
              id: EventId.make("rewind:late-provider-update"),
              type: "provider-thread.updated",
              threadId: root,
              occurredAt: yield* DateTime.now,
              payload: oldProvider,
            },
          ],
        });
        yield* send(root, "plain prompt after rewind");

        const forkRun = (yield* read()).runs.at(-1)!;
        const portableSideChat = ThreadId.make("thread:rewind-portable-side-chat");
        yield* fork(portableSideChat);
        const nativeSideChat = ThreadId.make("thread:rewind-native-side-chat");
        yield* fork(nativeSideChat);
        const branch = ThreadId.make("thread:rewind-branch");
        yield* fork(branch, { sideChat: false });
        yield* send(branch, "prompt on the normal fork", CODEX_MODEL_SELECTION);

        yield* detach(root);
        yield* Ref.set(failResumeOnce, true);
        yield* send(root, "recover native conversation");
        yield* send(root, "switch to Codex", CODEX_MODEL_SELECTION);

        const latest = (yield* read()).runs.at(-1)!;
        yield* rewind(latest.id, nextArchive);
        yield* send(root, "plain prompt after second rewind");
        yield* send(portableSideChat, "portable delayed side chat", CODEX_MODEL_SELECTION);
        yield* send(nativeSideChat, "native fallback delayed side chat");
        const descendant = ThreadId.make("thread:rewind-descendant");
        yield* fork(descendant, { sourceThreadId: branch });
        yield* send(descendant, "portable side chat from normal fork");
        const historical = ThreadId.make("thread:rewind-historical");
        yield* fork(historical, { sourcePoint: { type: "run", runId: forkRun.id } });
        yield* send(historical, "explicit historical side chat", CODEX_MODEL_SELECTION);
        assert.isTrue(
          (yield* read(nativeSideChat)).turnItems.some(
            (item) => item.type === "system_notice" && item.title === "Native fork failed",
          ),
        );
        assert.deepEqual(yield* messages(nextArchive), [
          "plain prompt after rewind",
          "recover native conversation",
          "switch to Codex",
        ]);
        yield* send(nextArchive, "continue second archive");
        const nextSideChat = ThreadId.make("thread:rewind-next-side-chat");
        yield* fork(nextSideChat);
        yield* send(root, "live parent turn in the same segment");
        yield* send(nextSideChat, "portable side chat after second rewind", CODEX_MODEL_SELECTION);

        const branchArchive = ThreadId.make("thread:rewind-branch-archive");
        yield* rewind((yield* read(branch)).runs.at(-1)!.id, branchArchive, branch);
        const branchArchiveProjection = yield* read(branchArchive);
        const branchArchiveShell = yield* orchestrator.getThreadShell(branchArchive);
        const archiveHead = yield* orchestrator.getTimelinePage(branchArchive, {
          view: "messages",
          limit: 1,
        });
        const archiveTail = yield* orchestrator.getTimelinePage(branchArchive, {
          view: "messages",
          limit: 20,
          afterPosition: archiveHead.items[0]!.position,
        });
        const branchArchiveMessages = [...archiveHead.items, ...archiveTail.items].flatMap(
          ({ item }) => (item.type === "user_message" ? [item.text] : []),
        );
        const { projection: archiveWindow } = yield* orchestrator.getThreadSnapshotWindow(
          branchArchive,
          { rowLimit: 20, userTurnLimit: 2 },
        );
        expect
          .soft(branchArchiveShell?.visibleItemCount)
          .toBe(branchArchiveProjection.visibleTurnItems.length);
        expect
          .soft(archiveWindow.visibleTurnItems.map((row) => row.sourceItemId))
          .toEqual(branchArchiveProjection.visibleTurnItems.map((row) => row.sourceItemId));
        yield* send(branchArchive, "continue fork archive");
        yield* detach(branchArchive);
        yield* Ref.set(failResumeOnce, true);
        yield* send(branchArchive, "recover fork archive");

        const turns = yield* Ref.get(capturedTurns);
        const turn = (prompt: string) => turns.find(({ text }) => text.endsWith(prompt))!;
        assert.include(turn("continue archived history").text, "archived Claude history");
        const archiveRecovery = turn("recover archive conversation");
        assert.notEqual(
          archiveRecovery.nativeThreadId,
          turn("continue archived history").nativeThreadId,
        );
        assert.include(archiveRecovery.text, "continue archived history");
        expect.soft(archiveRecovery.text).toContain("archived Codex history");
        expect.soft(archiveRecovery.text).toContain("archived Claude history");
        for (const prompt of [
          "portable delayed side chat",
          "native fallback delayed side chat",
          "portable side chat from normal fork",
        ]) {
          assert.include(turn(prompt).text, "plain prompt after rewind");
          expect.soft(turn(prompt).text).not.toContain("archived Claude history");
          expect.soft(turn(prompt).text).not.toContain("archived Codex history");
          expect.soft(turn(prompt).text).not.toContain("recover native conversation");
          expect.soft(turn(prompt).text).not.toContain("switch to Codex");
          expect.soft(turn(prompt).text).not.toContain("plain prompt after second rewind");
        }
        assert.include(
          turn("portable side chat from normal fork").text,
          "prompt on the normal fork",
        );
        const historicalPrompt = turn("explicit historical side chat").text;
        assert.include(historicalPrompt, "archived Codex history");
        assert.include(historicalPrompt, "archived Claude history");
        assert.include(historicalPrompt, "plain prompt after rewind");
        assert.notInclude(historicalPrompt, "recover native conversation");
        const plainPrompt = turn("plain prompt after rewind");
        assert.equal(plainPrompt.text, "plain prompt after rewind");
        assert.notEqual(plainPrompt.nativeThreadId, turn("archived Claude history").nativeThreadId);
        assert.notEqual(
          turn("switch to Codex").nativeThreadId,
          turn("archived Codex history").nativeThreadId,
        );
        for (const prompt of ["recover native conversation", "switch to Codex"]) {
          assert.include(turn(prompt).text, "plain prompt after rewind");
          assert.notInclude(turn(prompt).text, "archived Claude history");
          assert.notInclude(turn(prompt).text, "archived Codex history");
          assert.notInclude(turn(prompt).text, "continue archived history");
        }
        const secondArchive = turn("continue second archive").text;
        assert.include(secondArchive, "plain prompt after rewind");
        assert.notInclude(secondArchive, "archived Codex history");
        assert.notInclude(secondArchive, "archived Claude history");
        const secondSideChat = turn("portable side chat after second rewind").text;
        assert.include(secondSideChat, "plain prompt after second rewind");
        assert.notInclude(secondSideChat, "live parent turn in the same segment");
        for (const prompt of ["continue fork archive", "recover fork archive"]) {
          expect.soft(turn(prompt).text).toContain("plain prompt after rewind");
          expect.soft(turn(prompt).text).toContain("prompt on the normal fork");
          expect.soft(turn(prompt).text).not.toContain("archived Codex history");
          expect.soft(turn(prompt).text).not.toContain("archived Claude history");
        }
        assert.include(turn("recover fork archive").text, "continue fork archive");
        expect
          .soft(branchArchiveMessages)
          .toEqual(["plain prompt after rewind", "prompt on the normal fork"]);
        assert.notInclude(secondSideChat, "plain prompt after rewind");
        assert.notInclude(secondSideChat, "archived Codex history");
        assert.notInclude(secondSideChat, "archived Claude history");
        assert.deepEqual(yield* messages(archive), [
          "archived Codex history",
          "archived Claude history",
          "continue archived history",
          "recover archive conversation",
        ]);
      }).pipe(
        Effect.provide(
          ProviderReplayHarness.layerWithRegistry(
            {
              name: "context-rewind",
              runtimePolicyOverride: {
                cwd,
                approvalPolicy: "never",
                sandboxPolicy: {
                  type: "readOnly",
                  access: { type: "fullAccess" },
                  networkAccess: false,
                },
              },
            },
            layerRegistry,
          ),
        ),
      );
    }),
  );

  it.live(
    "starts a scheduled fresh run while the previous run's session still has background work",
    () =>
      Effect.gen(function* () {
        const cwd = yield* checkpointWorkspace("scheduled-fresh-background");
        const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const closedSessions = yield* Ref.make<ReadonlyArray<string>>([]);
        const backgroundWork = yield* Ref.make(false);
        const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
          makeTestAdapter({
            instanceId: CLAUDE_MODEL_SELECTION.instanceId,
            driver: CLAUDE_DRIVER,
            capabilities: ClaudeProviderCapabilitiesV2,
            modelSelection: CLAUDE_MODEL_SELECTION,
            responseByRunOrdinal: {},
            capturedTurns,
            closedSessions,
            backgroundWork,
            nativeThreadGeneration: yield* Ref.make(0),
          }),
        ]);
        const threadId = ThreadId.make("thread:scheduled-fresh-background");
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          // The command ScheduledTaskService sends for a fresh-session schedule.
          const fire = (name: string) =>
            orchestrator.dispatch({
              type: "message.dispatch",
              origin: { kind: "user" as const },
              createdBy: "user",
              creationSource: "web",
              commandId: CommandId.make(`scheduled-task:scheduled-fresh-background:${name}`),
              threadId,
              messageId: MessageId.make(`message:scheduled-fresh-background:${name}`),
              scheduledTaskId: ScheduledTaskId.make("scheduled-fresh-background"),
              text: `Scheduled ${name}`,
              attachments: [],
              modelSelection: CLAUDE_MODEL_SELECTION,
              freshContext: true,
              dispatchMode: { type: "queue_after_active" },
            });
          yield* orchestrator.dispatch({
            type: "thread.create",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make("command:scheduled-fresh-background:create"),
            threadId,
            projectId: ProjectId.make("project:scheduled-fresh-background"),
            title: "Scheduled fresh session",
            modelSelection: CLAUDE_MODEL_SELECTION,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: cwd,
          });
          yield* fire("first");
          yield* worker.drain();
          yield* waitForIdle(threadId);
          // The first run left a background command running after its turn ended.
          yield* Ref.set(backgroundWork, true);
          yield* fire("second");
          yield* worker.drain();
          yield* waitForIdle(threadId);
          const turns = yield* Ref.get(capturedTurns);
          const turnFor = (name: string) =>
            turns.find((turn) => turn.text.endsWith(`Scheduled ${name}`));
          assert.isDefined(turnFor("second"));
          assert.notEqual(turnFor("second")!.nativeThreadId, turnFor("first")!.nativeThreadId);
          // Closing the busy session would end its background work.
          assert.deepEqual(yield* Ref.get(closedSessions), []);
        }).pipe(
          Effect.provide(
            ProviderReplayHarness.layerWithRegistry(
              {
                name: "scheduled-fresh-background",
                runtimePolicyOverride: {
                  cwd,
                  approvalPolicy: "never",
                  sandboxPolicy: {
                    type: "readOnly",
                    access: { type: "fullAccess" },
                    networkAccess: false,
                  },
                },
              },
              layerRegistry,
            ),
          ),
        );
      }),
  );

  it.live("keeps the user's conversation after a scheduled fresh run in the same thread", () =>
    Effect.gen(function* () {
      const cwd = yield* checkpointWorkspace("scheduled-fresh-user-chat");
      const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
        makeTestAdapter({
          instanceId: CLAUDE_MODEL_SELECTION.instanceId,
          driver: CLAUDE_DRIVER,
          capabilities: ClaudeProviderCapabilitiesV2,
          modelSelection: CLAUDE_MODEL_SELECTION,
          responseByRunOrdinal: { 2: "Private scheduled reply" },
          capturedTurns,
          nativeThreadGeneration: yield* Ref.make(0),
        }),
      ]);
      const threadId = ThreadId.make("thread:scheduled-fresh-user-chat");
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const send = (name: string, scheduled: boolean) =>
          orchestrator.dispatch({
            type: "message.dispatch",
            origin: { kind: "user" as const },
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make(`command:scheduled-fresh-user-chat:${name}`),
            threadId,
            messageId: MessageId.make(`message:scheduled-fresh-user-chat:${name}`),
            text: name,
            attachments: [],
            modelSelection: CLAUDE_MODEL_SELECTION,
            dispatchMode: { type: "queue_after_active" },
            ...(scheduled
              ? {
                  scheduledTaskId: ScheduledTaskId.make("scheduled-fresh-user-chat"),
                  freshContext: true,
                }
              : {}),
          });
        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("command:scheduled-fresh-user-chat:create"),
          threadId,
          projectId: ProjectId.make("project:scheduled-fresh-user-chat"),
          title: "User chat with a fresh-session schedule",
          modelSelection: CLAUDE_MODEL_SELECTION,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: cwd,
        });
        const eventSink = yield* EventSink.EventSinkV2;
        for (const [name, scheduled] of [
          ["user-first", false],
          ["scheduled", true],
          ["user-second", false],
          ["compaction", false],
          ["scheduled-after-compaction", true],
          ["user-third", false],
        ] as const) {
          if (name === "compaction") {
            // The user's run compacts, so later dispatches no longer read the first scheduled run's message.
            const run = (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1)!;
            const compactedAt = yield* DateTime.now;
            yield* eventSink.write({
              events: [
                {
                  id: EventId.make("event:scheduled-fresh-user-chat:compaction"),
                  type: "turn-item.updated",
                  threadId,
                  runId: run.id,
                  nodeId: run.rootNodeId!,
                  occurredAt: compactedAt,
                  payload: {
                    id: TurnItemId.make("item:scheduled-fresh-user-chat:compaction"),
                    threadId,
                    runId: run.id,
                    nodeId: run.rootNodeId,
                    providerThreadId: run.providerThreadId,
                    providerTurnId: null,
                    nativeItemRef: null,
                    parentItemId: null,
                    ordinal: 1_000,
                    status: "completed",
                    title: null,
                    startedAt: compactedAt,
                    completedAt: compactedAt,
                    updatedAt: compactedAt,
                    type: "compaction",
                    driver: CLAUDE_DRIVER,
                  },
                },
              ],
            });
            continue;
          }
          yield* send(name, scheduled);
          yield* worker.drain();
          yield* waitForIdle(threadId);
        }
        const store = yield* ProjectionStore.ProjectionStoreV2;
        const { thread, runs } = yield* store.getThreadRecords(threadId, ["runs"]);
        const scheduledRun = runs.find(
          (run) =>
            run.userMessageId === MessageId.make("message:scheduled-fresh-user-chat:scheduled"),
        )!;
        const page = yield* store.getTimelinePage(threadId, {
          view: "messages",
          beforePosition: Infinity,
          limit: 300,
        });
        const promptIndex = page.items.findIndex(
          ({ item }) =>
            item.type === "user_message" && item.messageId === scheduledRun.userMessageId,
        );
        assert.isAtLeast(promptIndex, 0);
        assert.isTrue(
          page.items.some(
            ({ item }) => item.type === "assistant_message" && item.runId === scheduledRun.id,
          ),
        );
        const source = yield* readChatReplaySource(store, thread, runs);
        const preview = chatReplayPreview({ ...source, runs, delegated: false });
        assert.equal(preview.eligibleMessages, page.items.length - 4);
        const lastReply = page.items.at(-1)!.item;
        assert(lastReply.type === "assistant_message");
        const occurredAt = yield* DateTime.now;
        yield* eventSink.write({
          events: Array.from(
            { length: 300 - (page.items.length - promptIndex - 1) },
            (_, index) => ({
              id: EventId.make(`event:scheduled-fresh-user-chat:filler:${index}`),
              type: "turn-item.updated" as const,
              threadId,
              runId: lastReply.runId ?? undefined,
              nodeId: lastReply.nodeId ?? undefined,
              occurredAt,
              payload: {
                ...lastReply,
                id: TurnItemId.make(`item:scheduled-fresh-user-chat:filler:${index}`),
                messageId: MessageId.make(`message:scheduled-fresh-user-chat:filler:${index}`),
                ordinal: 2_000 + index,
              },
            }),
          ),
        });
        const clippedPage = yield* store.getTimelinePage(threadId, {
          view: "messages",
          beforePosition: Infinity,
          limit: 300,
        });
        assert.lengthOf(clippedPage.items, 300);
        assert.isTrue(
          clippedPage.items.some(
            ({ item }) => item.type === "assistant_message" && item.runId === scheduledRun.id,
          ),
        );
        assert.isFalse(
          clippedPage.items.some(
            ({ item }) =>
              item.type === "user_message" && item.messageId === scheduledRun.userMessageId,
          ),
        );
        const clippedSource = yield* readChatReplaySource(store, thread, runs);
        assert.isTrue(clippedSource.hasEarlier);
        assert.equal(clippedSource.fromRunOrdinal, source.fromRunOrdinal);
        assert.isFalse(clippedSource.rows.some(({ item }) => item.runId === scheduledRun.id));
        const turns = yield* Ref.get(capturedTurns);
        const turnFor = (name: string) => turns.find((turn) => turn.text.endsWith(name));
        assert.notEqual(
          turnFor("scheduled")!.nativeThreadId,
          turnFor("user-first")!.nativeThreadId,
        );
        const replay = turnFor("user-third")!.text;
        assert.include(replay, ': "user-first"\n');
        assert.include(replay, ': "user-second"\n');
        assert.notInclude(replay, "Private scheduled reply");
        // The scheduled run's fresh session must not replace the user's conversation.
        assert.equal(turnFor("user-second")!.nativeThreadId, turnFor("user-first")!.nativeThreadId);
        assert.equal(turnFor("user-third")!.nativeThreadId, turnFor("user-first")!.nativeThreadId);
      }).pipe(
        Effect.provide(
          ProviderReplayHarness.layerWithRegistry(
            {
              name: "scheduled-fresh-user-chat",
              runtimePolicyOverride: {
                cwd,
                approvalPolicy: "never",
                sandboxPolicy: {
                  type: "readOnly",
                  access: { type: "fullAccess" },
                  networkAccess: false,
                },
              },
            },
            layerRegistry,
            { serverSettings: { chatReplayTokens: 2_000 } },
          ),
        ),
      );
    }),
  );

  it.live("keeps the thread a queued fresh run reserved for that run", () =>
    Effect.gen(function* () {
      const cwd = yield* checkpointWorkspace("fresh-context-reserved");
      const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
        makeTestAdapter({
          instanceId: CLAUDE_MODEL_SELECTION.instanceId,
          driver: CLAUDE_DRIVER,
          capabilities: ClaudeProviderCapabilitiesV2,
          modelSelection: CLAUDE_MODEL_SELECTION,
          responseByRunOrdinal: {},
          capturedTurns,
          nativeThreadGeneration: yield* Ref.make(0),
          holdFirstTurn: started,
          releaseFirstTurn: release,
          holdRunOrdinal: 2,
        }),
        makeTestAdapter({
          instanceId: CODEX_MODEL_SELECTION.instanceId,
          driver: CODEX_DRIVER,
          capabilities: CodexProviderCapabilitiesV2,
          modelSelection: CODEX_MODEL_SELECTION,
          responseByRunOrdinal: {},
          capturedTurns,
          nativeThreadGeneration: yield* Ref.make(0),
        }),
      ]);
      const reservedThreadId = ThreadId.make("thread:fresh-context-reserved");
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const send = (
          name: string,
          modelSelection: ModelSelection,
          options: { readonly freshContext?: boolean } = {},
        ) =>
          orchestrator.dispatch({
            type: "message.dispatch",
            origin: { kind: "user" as const },
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make(`command:fresh-context-reserved:${name}`),
            threadId: reservedThreadId,
            messageId: MessageId.make(`message:fresh-context-reserved:${name}`),
            text: `Prompt ${name}`,
            attachments: [],
            modelSelection,
            ...options,
            dispatchMode: { type: "queue_after_active" },
          });
        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("command:fresh-context-reserved:create"),
          threadId: reservedThreadId,
          projectId: ProjectId.make("project:fresh-context-reserved"),
          title: "Fresh context reserved",
          modelSelection: CODEX_MODEL_SELECTION,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: cwd,
        });
        yield* send("zero", CODEX_MODEL_SELECTION);
        yield* worker.drain();
        yield* waitForIdle(reservedThreadId);
        yield* send("alpha", CLAUDE_MODEL_SELECTION);
        yield* Deferred.await(started);
        yield* worker.drain();
        // Queued while no fresh run has started: gamma binds to zero's Codex thread, and
        // delta reserves its own. Once beta starts, gamma must not take delta's thread.
        yield* send("beta", CLAUDE_MODEL_SELECTION, { freshContext: true });
        yield* send("gamma", CODEX_MODEL_SELECTION);
        yield* send("delta", CODEX_MODEL_SELECTION, { freshContext: true });
        yield* Deferred.succeed(release, undefined);
        yield* worker.drain();
        yield* waitForIdle(reservedThreadId);
        yield* worker.drain();
        const turns = yield* Ref.get(capturedTurns);
        const turnFor = (name: string) =>
          turns.find((turn) => turn.text.endsWith(`Prompt ${name}`))!;

        assert.notEqual(turnFor("gamma").providerThreadId, turnFor("zero").providerThreadId);
        assert.notEqual(turnFor("delta").providerThreadId, turnFor("gamma").providerThreadId);
        assert.notEqual(turnFor("delta").nativeThreadId, turnFor("gamma").nativeThreadId);
        assert.equal(turnFor("delta").text, "Prompt delta");
      }).pipe(
        Effect.provide(
          ProviderReplayHarness.layerWithRegistry(
            {
              name: "fresh-context-reserved",
              runtimePolicyOverride: {
                cwd,
                approvalPolicy: "never",
                sandboxPolicy: {
                  type: "readOnly",
                  access: { type: "fullAccess" },
                  networkAccess: false,
                },
              },
            },
            layerRegistry,
          ),
        ),
      );
    }),
  );

  // regression: #21314 a queued PR update must follow the provider that took over the thread
  it.live.each([
    ["automatic", "Claude"],
    ["queue.resume", "compatible Codex"],
  ] as const)(
    "delivers a queued PR update on the current provider through %s (%s)",
    ([delivery, target]) =>
      Effect.gen(function* () {
        const cwd = yield* checkpointWorkspace(`pr-wake-${delivery}`);
        const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const started = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const compatible = target === "compatible Codex";
        const selection = {
          ...(compatible
            ? { ...CODEX_MODEL_SELECTION, instanceId: ProviderInstanceId.make("codex-alternate") }
            : CLAUDE_MODEL_SELECTION),
          options: [{ id: "reasoningEffort", value: "low" }],
        };
        const targetCapabilities = compatible
          ? {
              ...CodexProviderCapabilitiesV2,
              context: {
                ...CodexProviderCapabilitiesV2.context,
                canConsumeHandoffSummaries: false,
              },
            }
          : ClaudeProviderCapabilitiesV2;
        const adapters = [
          makeTestAdapter({
            instanceId: CODEX_MODEL_SELECTION.instanceId,
            driver: CODEX_DRIVER,
            capabilities: CodexProviderCapabilitiesV2,
            modelSelection: CODEX_MODEL_SELECTION,
            responseByRunOrdinal: {},
            capturedTurns,
            holdFirstTurn: started,
            releaseFirstTurn: release,
            failedRunOrdinals: new Set([1]),
            failure: makeProviderFailure({
              message: "Usage limit reached",
              class: "usage_limit",
              code: "usage_limit",
            }),
          }),
          makeTestAdapter({
            instanceId: selection.instanceId,
            driver: compatible ? CODEX_DRIVER : CLAUDE_DRIVER,
            capabilities: targetCapabilities,
            modelSelection: selection,
            responseByRunOrdinal: {},
            capturedTurns,
          }),
        ];
        const layerRegistry = compatible
          ? Layer.succeed(
              ProviderAdapterRegistry.ProviderAdapterRegistryV2,
              ProviderAdapterRegistry.ProviderAdapterRegistryV2.of({
                get: (instanceId) => {
                  const adapter = adapters.find((candidate) => candidate.instanceId === instanceId);
                  return adapter === undefined
                    ? Effect.fail(
                        new ProviderAdapterRegistry.ProviderAdapterRegistryLookupError({
                          instanceId,
                        }),
                      )
                    : Effect.succeed(adapter);
                },
                list: () => Effect.succeed(adapters.map((adapter) => adapter.instanceId)),
                getMetadata: (instanceId) =>
                  Effect.succeed({
                    driver: CODEX_DRIVER,
                    continuationKey: "codex:shared-native-account-history",
                    enabled: true,
                    capabilities:
                      instanceId === selection.instanceId
                        ? targetCapabilities
                        : CodexProviderCapabilitiesV2,
                  }),
              }),
            )
          : ProviderAdapterRegistry.layerFromAdapters(adapters);
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const dispatch = (text: string, modelSelection: ModelSelection) =>
            orchestrator.dispatch({
              type: "message.dispatch",
              origin: { kind: "user" as const },
              commandId: CommandId.make(text),
              messageId: MessageId.make(text),
              threadId,
              text,
              modelSelection,
              attachments: [],
              createdBy: "user",
              creationSource: "web",
              dispatchMode: { type: "start_immediately" },
            });
          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make("create"),
            threadId,
            projectId,
            createdBy: "user",
            creationSource: "web",
            title: "PR wake",
            modelSelection: CODEX_MODEL_SELECTION,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: cwd,
          });
          yield* dispatch("Original work", CODEX_MODEL_SELECTION);
          yield* Deferred.await(started);
          yield* orchestrator.dispatch(
            unattributed({
              type: "message.dispatch",
              origin: { kind: "user" as const },
              commandId: CommandId.make("wake"),
              messageId: MessageId.make("wake"),
              threadId,
              text: "Review the new PR comments",
              attachments: [],
              createdBy: "agent",
              creationSource: "server",
              dispatchMode: { type: "queue_after_active" },
              notification: {
                source: { kind: "monitor" },
                outcome: "updated",
                summary: "New PR comments",
              },
            }),
          );
          const [active, wake] = (yield* orchestrator.getThreadProjection(threadId)).runs;
          assert.isDefined(active);
          assert.isDefined(wake);
          assert.equal(wake.status, "queued");
          yield* Deferred.succeed(release, undefined);
          yield* orchestrator.streamStoredEvents.pipe(
            Stream.filter(
              ({ event }) =>
                event.type === "run.updated" &&
                event.runId === active.id &&
                event.payload.status === "failed",
            ),
            Stream.runHead,
          );
          yield* worker.drain();

          if (delivery === "automatic") {
            yield* dispatch("Take over the work", selection);
          } else {
            yield* orchestrator.dispatch({
              type: "thread.model-selection.set",
              commandId: CommandId.make("select"),
              threadId,
              modelSelection: selection,
            });
            yield* orchestrator.dispatch({
              type: "queue.resume",
              commandId: CommandId.make("resume"),
              threadId,
            });
          }
          yield* orchestrator.streamStoredEvents.pipe(
            Stream.filter(
              ({ event }) =>
                event.type === "run.updated" &&
                event.runId === wake.id &&
                (event.payload.status === "completed" || event.payload.status === "failed"),
            ),
            Stream.runHead,
          );
          yield* worker.drain();
          const after = yield* orchestrator.getThreadProjection(threadId);
          const turns = yield* Ref.get(capturedTurns);
          assert.lengthOf(turns, delivery === "automatic" ? 3 : 2);
          const executed = turns.at(-1)!;
          assert.equal(executed.driver, compatible ? CODEX_DRIVER : CLAUDE_DRIVER);
          assert.include(executed.text, "Review the new PR comments");
          assert.deepEqual(executed.modelSelection, selection);
          assert.deepEqual(after.thread.modelSelection, selection);
          const delivered = after.runs.find((run) => run.id === wake.id)!;
          assert.equal(delivered.status, "completed");
          assert.deepEqual(delivered.modelSelection, selection);
          assert.equal(delivered.providerInstanceId, selection.instanceId);
          assert.equal(delivered.providerThreadId, executed.providerThreadId);
          assert.equal(after.thread.activeProviderThreadId, delivered.providerThreadId);
          if (delivery === "automatic") {
            assert.equal(executed.providerThreadId, turns[1]!.providerThreadId);
            assert.equal(executed.nativeThreadId, turns[1]!.nativeThreadId);
          }
          if (compatible) {
            assert.equal(executed.nativeThreadId, turns[0]!.nativeThreadId);
            assert.isEmpty(after.contextHandoffs);
          }
          assert.equal(
            after.providerThreads.find((entry) => entry.id === delivered.providerThreadId)
              ?.providerInstanceId,
            selection.instanceId,
          );
          assert.equal(
            after.turnItems.find(
              (entry) => entry.type === "notification" && entry.runId === wake.id,
            )?.providerThreadId,
            delivered.providerThreadId,
          );
          const attempt = after.attempts.find((entry) => entry.id === delivered.activeAttemptId);
          const root = after.nodes.find((entry) => entry.id === delivered.rootNodeId);
          assert.equal(attempt?.providerInstanceId, selection.instanceId);
          assert.equal(attempt?.providerThreadId, delivered.providerThreadId);
          assert.equal(root?.providerThreadId, delivered.providerThreadId);
          assert.equal(
            after.checkpointScopes.find((entry) => entry.id === root?.checkpointScopeId)
              ?.providerThreadId,
            delivered.providerThreadId,
          );
        }).pipe(
          Effect.provide(
            ProviderReplayHarness.layerWithRegistry(
              { name: `pr-wake-${delivery}`, runtimePolicyOverride: { cwd } },
              layerRegistry,
            ),
          ),
        );
      }),
  );

  it.live("fails an unsupported queued handoff and advances to the next queued provider", () =>
    Effect.gen(function* () {
      const cwd = yield* checkpointWorkspace("queued-handoff-rejection");
      const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const started = yield* Deferred.make<void>();
      const rejectedThreadId = ThreadId.make("thread:queued-handoff-rejection");
      const rejectedMessageId = MessageId.make("message:queued-handoff-rejection:claude");
      const unsupportedClaudeCapabilities = {
        ...ClaudeProviderCapabilitiesV2,
        context: {
          ...ClaudeProviderCapabilitiesV2.context,
          canConsumeHandoffSummaries: false,
        },
      };
      const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
        makeTestAdapter({
          instanceId: CODEX_MODEL_SELECTION.instanceId,
          driver: CODEX_DRIVER,
          capabilities: CodexProviderCapabilitiesV2,
          modelSelection: CODEX_MODEL_SELECTION,
          responseByRunOrdinal: { 3: "Later Codex queued turn complete" },
          capturedTurns,
          holdFirstTurn: started,
        }),
        makeTestAdapter({
          instanceId: CLAUDE_MODEL_SELECTION.instanceId,
          driver: CLAUDE_DRIVER,
          capabilities: unsupportedClaudeCapabilities,
          modelSelection: CLAUDE_MODEL_SELECTION,
          responseByRunOrdinal: {},
          capturedTurns,
        }),
      ]);
      const projection = yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const eventSink = yield* EventSink.EventSinkV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("command:queued-handoff-rejection:create"),
          threadId: rejectedThreadId,
          projectId: ProjectId.make("project:queued-handoff-rejection"),
          title: "Queued handoff rejection",
          modelSelection: CODEX_MODEL_SELECTION,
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
          commandId: CommandId.make("command:queued-handoff-rejection:first"),
          threadId: rejectedThreadId,
          messageId: MessageId.make("message:queued-handoff-rejection:first"),
          text: "First Codex turn",
          attachments: [],
          modelSelection: CODEX_MODEL_SELECTION,
          dispatchMode: { type: "start_immediately" },
        });
        yield* Deferred.await(started);
        const active = yield* orchestrator.getThreadProjection(rejectedThreadId);
        const now = yield* DateTime.now;
        yield* eventSink.write({
          events: [
            {
              id: EventId.make("event:queued-handoff-rejection:existing-item"),
              type: "turn-item.updated",
              threadId: rejectedThreadId,
              runId: active.runs[0]!.id,
              nodeId: active.runs[0]!.rootNodeId!,
              providerInstanceId: CODEX_MODEL_SELECTION.instanceId,
              occurredAt: now,
              payload: {
                id: TurnItemId.make("turn-item:queued-handoff-rejection:existing-item"),
                threadId: rejectedThreadId,
                runId: active.runs[0]!.id,
                nodeId: active.runs[0]!.rootNodeId!,
                providerThreadId: active.runs[0]!.providerThreadId,
                providerTurnId: null,
                nativeItemRef: null,
                parentItemId: null,
                ordinal: 150,
                status: "completed",
                title: null,
                inputIntent: "turn_start",
                startedAt: now,
                completedAt: now,
                updatedAt: now,
                type: "user_message",
                messageId: rejectedMessageId,
                text: "Unsupported Claude turn",
                attachments: [],
                createdBy: "user",
                creationSource: "web",
              },
            },
          ],
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          origin: { kind: "user" as const },
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("command:queued-handoff-rejection:claude"),
          threadId: rejectedThreadId,
          messageId: rejectedMessageId,
          text: "Unsupported Claude turn",
          attachments: [],
          modelSelection: CLAUDE_MODEL_SELECTION,
          dispatchMode: { type: "queue_after_active" },
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          origin: { kind: "user" as const },
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make("command:queued-handoff-rejection:later"),
          threadId: rejectedThreadId,
          messageId: MessageId.make("message:queued-handoff-rejection:later"),
          text: "Later Codex turn",
          attachments: [],
          modelSelection: CODEX_MODEL_SELECTION,
          dispatchMode: { type: "queue_after_active" },
        });
        const queued = yield* orchestrator.getThreadProjection(rejectedThreadId);
        assert.deepEqual(
          queued.runs.map((run) => run.status),
          ["running", "queued", "queued"],
        );
        const queuedItem = queued.turnItems.find(
          (item) => item.type === "user_message" && item.messageId === rejectedMessageId,
        );
        assert.equal(queuedItem?.runId, queued.runs[1]?.id);
        assert.equal(queuedItem?.providerThreadId, queued.runs[1]?.providerThreadId);
        assert.equal(queuedItem?.status, "pending");
        assert.isNull(queuedItem?.startedAt);
        assert.isNull(queuedItem?.completedAt);
        assert.isFalse(queued.visibleTurnItems.some((row) => row.item.id === queuedItem?.id));
        const queuedSequence = yield* eventSink.latestSequence({ threadId: rejectedThreadId });
        yield* eventSink.write({
          events: [
            {
              id: EventId.make("event:queued-handoff-rejection:first-complete"),
              type: "run.updated",
              threadId: rejectedThreadId,
              runId: queued.runs[0]!.id,
              providerInstanceId: CODEX_MODEL_SELECTION.instanceId,
              occurredAt: now,
              payload: { ...queued.runs[0]!, status: "completed", completedAt: now },
            },
          ],
        });
        yield* orchestrator.resumeQueuedRuns;
        yield* orchestrator.streamStoredEvents.pipe(
          Stream.filter(
            (event) =>
              event.event.type === "run.updated" &&
              event.event.runId === queued.runs[2]?.id &&
              event.event.payload.status === "completed",
          ),
          Stream.runHead,
        );
        yield* worker.drain();
        // Clients whose bounded snapshot omitted the hidden queued item must
        // receive it while the run is still queued, before it fails.
        const throughSequence = yield* eventSink.latestSequence({ threadId: rejectedThreadId });
        const failureEvents = yield* eventSink
          .stream({ threadId: rejectedThreadId, afterSequence: queuedSequence })
          .pipe(
            Stream.takeUntil((stored) => stored.sequence === throughSequence),
            Stream.map(({ event }) => event),
            Stream.filter((event) => event.runId === queued.runs[1]!.id),
            Stream.runCollect,
          );
        const republished = failureEvents.findIndex(
          (event) =>
            event.type === "turn-item.updated" &&
            event.payload.type === "user_message" &&
            event.payload.messageId === rejectedMessageId,
        );
        assert.isAtLeast(republished, 0);
        const restored = failureEvents[republished];
        assert.equal(restored?.type, "turn-item.updated");
        if (restored?.type === "turn-item.updated") {
          assert.deepEqual(restored.payload, {
            ...queuedItem,
            // Its run is now the second one, so it moves into that run's positions.
            ordinal: 2_000_001,
            status: "failed",
            completedAt: restored.occurredAt,
            updatedAt: restored.occurredAt,
          });
        }
        assert.isBelow(
          republished,
          failureEvents.findIndex(
            (event) => event.type === "run.updated" && event.payload.status === "failed",
          ),
        );
        return yield* orchestrator.getThreadProjection(rejectedThreadId);
      }).pipe(
        Effect.provide(
          ProviderReplayHarness.layerWithRegistry(
            {
              name: "queued-handoff-rejection",
              runtimePolicyOverride: {
                cwd,
                approvalPolicy: "never",
                sandboxPolicy: {
                  type: "readOnly",
                  access: { type: "fullAccess" },
                  networkAccess: false,
                },
              },
            },
            layerRegistry,
          ),
        ),
      );
      assert.deepEqual(
        projection.runs.map((run) => run.status),
        ["completed", "failed", "completed"],
      );
      assert.equal(projection.runs[1]?.queuePosition, null);
      assert.equal(
        projection.attempts.find((attempt) => attempt.runId === projection.runs[1]?.id)?.status,
        "failed",
      );
      assert.equal(
        projection.nodes.find((node) => node.runId === projection.runs[1]?.id)?.status,
        "failed",
      );
      assert.equal(projection.thread.providerInstanceId, CODEX_MODEL_SELECTION.instanceId);
      assert.lengthOf(projection.contextHandoffs, 1);
      assert.include((yield* Ref.get(capturedTurns)).at(-1)!.text, "Unsupported Claude turn");
      const failureItem = projection.turnItems.find(
        (item) => item.type === "error" && item.runId === projection.runs[1]?.id,
      );
      assert.equal(
        failureItem?.type === "error" ? failureItem.failure.code : null,
        "context_handoff_unsupported",
      );
      assert.isBelow(
        projection.turnItems.find(
          (item) => item.type === "user_message" && item.messageId === rejectedMessageId,
        )!.ordinal,
        failureItem!.ordinal,
      );
      assert.isTrue(
        projection.visibleTurnItems.some(
          ({ item }) => item.type === "user_message" && item.messageId === rejectedMessageId,
        ),
      );
      assert.deepEqual(
        (yield* Ref.get(capturedTurns)).map((turn) => turn.driver),
        [CODEX_DRIVER, CODEX_DRIVER],
      );
    }),
  );

  const importedFailureScenario = (queueBeforeFailure: boolean) =>
    Effect.scoped(
      Effect.gen(function* () {
        const importedThreadId = ThreadId.make("thread:provider-switch:legacy-import");
        const importedProjectId = ProjectId.make("project:provider-switch:legacy-import");
        const failedPrompt = "This first provider attempt should fail.";
        const recoveryPrompt = "What was the imported release marker?";
        const cwd = yield* checkpointWorkspace("provider-switch-legacy-import");
        const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const firstTurnStarted = yield* Deferred.make<void>();
        const releaseFirstTurn = yield* Deferred.make<void>();
        const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
          makeTestAdapter({
            instanceId: ProviderInstanceId.make("codex"),
            driver: CODEX_DRIVER,
            capabilities: CodexProviderCapabilitiesV2,
            modelSelection: CODEX_MODEL_SELECTION,
            responseByRunOrdinal: {},
            capturedTurns,
            failedRunOrdinals: new Set([1]),
            ...(queueBeforeFailure ? { holdFirstTurn: firstTurnStarted, releaseFirstTurn } : {}),
          }),
          makeTestAdapter({
            instanceId: ProviderInstanceId.make("claudeAgent"),
            driver: CLAUDE_DRIVER,
            capabilities: ClaudeProviderCapabilitiesV2,
            modelSelection: CLAUDE_MODEL_SELECTION,
            responseByRunOrdinal: { 2: "The imported release marker is violet." },
            capturedTurns,
          }),
        ]);
        const layerDatabase = SqlitePersistence.layerMemory;
        const layerEventStoreProvided = EventStore.layer.pipe(Layer.provideMerge(layerDatabase));
        const layerProjectionStoreProvided = ProjectionStore.layer.pipe(
          Layer.provideMerge(layerDatabase),
        );
        const layerStoresProvided = Layer.mergeAll(
          layerDatabase,
          layerEventStoreProvided,
          layerProjectionStoreProvided,
        );
        const layerEventSinkProvided = EventSink.layer.pipe(Layer.provide(layerStoresProvided));
        const layerImporterProvided = LegacyV1ThreadImporter.layer.pipe(
          Layer.provide(Layer.mergeAll(layerStoresProvided, layerEventSinkProvided)),
        );
        const layerMaintenanceProvided = ProjectionReplay.layer.pipe(
          Layer.provide(layerStoresProvided),
        );
        const layerOrchestratorProvided = ProviderReplayHarness.layerWithRegistry(
          {
            name: "provider-switch-legacy-import",
            runtimePolicyOverride: {
              cwd,
              approvalPolicy: "never",
              sandboxPolicy: {
                type: "readOnly",
                access: { type: "fullAccess" },
                networkAccess: false,
              },
            },
          },
          layerRegistry,
          { databaseLayer: layerDatabase },
        );
        const layerTest = Layer.mergeAll(
          layerStoresProvided,
          layerImporterProvided,
          layerMaintenanceProvided,
          layerOrchestratorProvided,
        );

        const projection = yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const importer = yield* LegacyV1ThreadImporter.LegacyV1ThreadImporter;
          const maintenance = yield* ProjectionReplay.ProjectionReplay;
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;

          yield* sql`
        INSERT INTO projection_projects (
          project_id,
          title,
          workspace_root,
          default_model_selection_json,
          scripts_json,
          created_at,
          updated_at,
          deleted_at
        ) VALUES (
          ${importedProjectId},
          'Imported provider switch project',
          ${cwd},
          '{"instanceId":"codex","model":"gpt-5.4"}',
          '[]',
          '2026-01-01T00:00:00.000Z',
          '2026-01-01T00:00:00.000Z',
          NULL
        )
      `;
          yield* sql`
        INSERT INTO projection_threads (
          thread_id,
          project_id,
          title,
          model_selection_json,
          runtime_mode,
          interaction_mode,
          branch,
          worktree_path,
          latest_turn_id,
          created_at,
          updated_at,
          archived_at,
          settled_override,
          settled_at,
          deleted_at
        ) VALUES (
          ${importedThreadId},
          ${importedProjectId},
          'Imported provider switch thread',
          '{"instanceId":"codex","model":"gpt-5.4"}',
          'full-access',
          'default',
          'main',
          ${cwd},
          NULL,
          '2026-01-01T00:00:00.000Z',
          '2026-01-01T00:00:00.000Z',
          NULL,
          NULL,
          NULL,
          NULL
        )
      `;
          yield* sql`
        INSERT INTO projection_thread_messages (
          message_id,
          thread_id,
          turn_id,
          role,
          text,
          attachments_json,
          is_streaming,
          created_at,
          updated_at
        ) VALUES
          (
            'message:provider-switch:legacy-import:user',
            ${importedThreadId},
            NULL,
            'user',
            'Remember that the imported release marker is violet.',
            '[]',
            0,
            '2026-01-01T01:00:00.000Z',
            '2026-01-01T01:00:00.000Z'
          ),
          (
            'message:provider-switch:legacy-import:assistant',
            ${importedThreadId},
            NULL,
            'assistant',
            'I will remember violet.',
            '[]',
            0,
            '2026-01-01T01:01:00.000Z',
            '2026-01-01T01:01:00.000Z'
          )
      `;

          yield* importer.reconcileShells;
          yield* maintenance.rebuild;
          yield* importer.ensureTranscript(importedThreadId);

          yield* orchestrator.dispatch({
            type: "message.dispatch",
            origin: { kind: "user" as const },
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make("command:provider-switch:legacy-import:failed"),
            threadId: importedThreadId,
            messageId: MessageId.make("message:provider-switch:legacy-import:failed"),
            text: failedPrompt,
            attachments: [],
            modelSelection: CODEX_MODEL_SELECTION,
            dispatchMode: { type: "start_immediately" },
          });
          if (queueBeforeFailure) {
            yield* Deferred.await(firstTurnStarted);
          } else {
            yield* waitForIdle(importedThreadId);
          }
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            origin: { kind: "user" as const },
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make("command:provider-switch:legacy-import:recovery"),
            threadId: importedThreadId,
            messageId: MessageId.make("message:provider-switch:legacy-import:recovery"),
            text: recoveryPrompt,
            attachments: [],
            modelSelection: CLAUDE_MODEL_SELECTION,
            dispatchMode: {
              type: queueBeforeFailure ? "queue_after_active" : "start_immediately",
            },
          });
          if (queueBeforeFailure) {
            const queued = yield* orchestrator.getThreadProjection(importedThreadId);
            assert.deepEqual(
              queued.runs.map((run) => run.status),
              ["running", "queued"],
            );
            assert.deepEqual(
              queued.contextHandoffs.map((handoff) => handoff.targetRunId),
              [queued.runs[0]?.id],
            );
            yield* Deferred.succeed(releaseFirstTurn, undefined);
            yield* orchestrator.streamStoredEvents.pipe(
              Stream.filter(
                (event) =>
                  event.event.type === "run.updated" &&
                  event.event.runId === queued.runs[1]?.id &&
                  event.event.payload.status === "completed",
              ),
              Stream.runHead,
            );
            yield* worker.drain();
          } else {
            yield* waitForIdle(importedThreadId);
          }
          const beforeRebuild = yield* orchestrator.getThreadProjection(importedThreadId);
          for (const attempt of beforeRebuild.attempts) {
            const nativeId = beforeRebuild.providerThreads.find(
              (thread) => thread.id === attempt.providerThreadId,
            )?.nativeThreadRef?.nativeId;
            assert.isDefined(nativeId);
            assert.equal(attempt.nativeThreadId, nativeId);
          }
          yield* maintenance.rebuild;
          const rebuilt = yield* orchestrator.getThreadProjection(importedThreadId);
          assert.deepEqual(rebuilt.attempts, beforeRebuild.attempts);
          return rebuilt;
        }).pipe(Effect.provide(layerTest));

        const turns = yield* Ref.get(capturedTurns);
        assert.deepEqual(
          projection.runs.map((run) => [run.providerInstanceId, run.status]),
          [
            ["codex", "failed"],
            ["claudeAgent", "completed"],
          ],
        );
        assert.sameDeepMembers(
          projection.contextHandoffs.map((handoff) => [
            handoff.targetRunId,
            handoff.strategy,
            handoff.status,
          ]),
          [
            [projection.runs[0]?.id, "manual_context", "ready"],
            [projection.runs[1]?.id, "manual_context", "ready"],
            [projection.runs[1]?.id, "full_thread_summary", "ready"],
          ],
        );
        const recoveryHandoff = projection.contextHandoffs.find(
          (handoff) => handoff.id === projection.runs[1]?.contextHandoffId,
        );
        assert.equal(recoveryHandoff?.strategy, "full_thread_summary");
        if (queueBeforeFailure) {
          const handoffItem = projection.turnItems.find(
            (item) => item.type === "handoff" && item.runId === projection.runs[1]?.id,
          );
          assert.equal(
            handoffItem?.type === "handoff" ? handoffItem.contextHandoffId : null,
            recoveryHandoff?.id,
          );
        }
        assert.include(turns[1]?.text ?? "", "Context handoff (manual_context):");
        assert.include(turns[1]?.text ?? "", "imported release marker is violet");
        assert.include(turns[1]?.text ?? "", "I will remember violet.");
        assert.include(turns[1]?.text ?? "", recoveryPrompt);
        assert.include(turns[1]?.text ?? "", failedPrompt);
      }),
    );
  it.live(
    "reissues imported v1 context when a queued provider starts after the first provider fails",
    () => importedFailureScenario(true),
  );

  it.live.each([
    "immediately",
    "behind a running turn",
    "after a cancelled queued switch",
  ] as const)(
    "hands a portable fork's inherited conversation to a provider switched %s",
    (variant) =>
      Effect.gen(function* () {
        const queued = variant !== "immediately";
        const cancelled = variant === "after a cancelled queued switch";
        const key = cancelled ? "cancelled" : queued ? "queued" : "immediate";
        const cwd = yield* checkpointWorkspace(`fork-switch-history-${key}`);
        const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const started = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([
          makeTestAdapter({
            instanceId: CODEX_MODEL_SELECTION.instanceId,
            driver: CODEX_DRIVER,
            capabilities: CodexProviderCapabilitiesV2,
            modelSelection: CODEX_MODEL_SELECTION,
            responseByRunOrdinal: { 1: "The release marker is violet." },
            capturedTurns,
          }),
          makeTestAdapter({
            instanceId: CLAUDE_MODEL_SELECTION.instanceId,
            driver: CLAUDE_DRIVER,
            capabilities: ClaudeProviderCapabilitiesV2,
            modelSelection: CLAUDE_MODEL_SELECTION,
            responseByRunOrdinal: {},
            capturedTurns,
            ...(queued ? { holdFirstTurn: started, releaseFirstTurn: release } : {}),
          }),
        ]);
        const sourceThreadId = ThreadId.make(`thread:fork-switch-history:${key}:source`);
        const forkThreadId = ThreadId.make(`thread:fork-switch-history:${key}:fork`);
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const send = (threadId: ThreadId, name: string, modelSelection: ModelSelection) =>
            orchestrator.dispatch({
              type: "message.dispatch",
              origin: { kind: "user" as const },
              createdBy: "user",
              creationSource: "web",
              commandId: CommandId.make(`command:fork-switch-history:${key}:${name}`),
              threadId,
              messageId: MessageId.make(`message:fork-switch-history:${key}:${name}`),
              text: `Prompt ${name}`,
              attachments: [],
              modelSelection,
              dispatchMode: { type: "start_immediately" },
            });
          const settle = (threadId: ThreadId) =>
            worker.drain().pipe(
              Effect.andThen(waitForIdle(threadId)),
              Effect.tap(() => worker.drain()),
            );
          yield* orchestrator.dispatch({
            type: "thread.create",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make(`command:fork-switch-history:${key}:create`),
            threadId: sourceThreadId,
            projectId,
            title: "Fork switch history",
            modelSelection: CODEX_MODEL_SELECTION,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
          });
          yield* send(sourceThreadId, "source", CODEX_MODEL_SELECTION);
          const source = yield* settle(sourceThreadId);
          yield* orchestrator.dispatch({
            type: "thread.fork",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make(`command:fork-switch-history:${key}:fork`),
            sourceThreadId,
            targetThreadId: forkThreadId,
            sourcePoint: { type: "run", runId: source.runs[0]!.id },
            title: "Fork",
          });
          // A first turn on another provider resolves the fork through portable context.
          yield* send(forkThreadId, "fork-claude", CLAUDE_MODEL_SELECTION);
          if (queued) {
            yield* Deferred.await(started);
            yield* worker.drain();
            yield* send(
              forkThreadId,
              cancelled ? "fork-codex-cancelled" : "fork-codex",
              CODEX_MODEL_SELECTION,
            );
            if (cancelled) {
              // The cancelled run leaves its reserved Codex row behind without a native thread.
              const pending = (yield* orchestrator.getThreadProjection(forkThreadId)).runs.at(-1)!;
              yield* orchestrator.dispatch({
                type: "queued-run.cancel",
                commandId: CommandId.make(`command:fork-switch-history:${key}:cancel`),
                threadId: forkThreadId,
                runId: pending.id,
              });
            }
            yield* Deferred.succeed(release, undefined);
            if (cancelled) {
              yield* settle(forkThreadId);
              yield* send(forkThreadId, "fork-codex", CODEX_MODEL_SELECTION);
            }
          } else {
            yield* settle(forkThreadId);
            yield* send(forkThreadId, "fork-codex", CODEX_MODEL_SELECTION);
          }
          yield* settle(forkThreadId);
          yield* send(forkThreadId, "fork-claude-again", CLAUDE_MODEL_SELECTION);
          yield* settle(forkThreadId);

          const turns = yield* Ref.get(capturedTurns);
          const turnFor = (name: string) =>
            turns.find((turn) => turn.text.endsWith(`Prompt ${name}`))!.text;
          const switched = turnFor("fork-codex");
          // The switched provider gets the conversation the fork shows, oldest first.
          assert.include(switched, "Prompt source");
          const positions = ["Prompt source", "release marker is violet", "Prompt fork-claude"].map(
            (text) => switched.indexOf(text),
          );
          assert.deepEqual(
            positions,
            positions.toSorted((a, b) => a - b),
          );
          // Claude already saw the inherited rows, so its return only carries the Codex run.
          const returned = turnFor("fork-claude-again");
          assert.include(returned, "Prompt fork-codex");
          assert.notInclude(returned, "Prompt source");
        }).pipe(
          Effect.provide(
            ProviderReplayHarness.layerWithRegistry(
              {
                name: `fork-switch-history-${key}`,
                runtimePolicyOverride: {
                  cwd,
                  approvalPolicy: "never",
                  sandboxPolicy: {
                    type: "readOnly",
                    access: { type: "fullAccess" },
                    networkAccess: false,
                  },
                },
              },
              layerRegistry,
            ),
          ),
        );
      }),
  );

  describe("rewind to a reply with a summary", () => {
    const SUMMARY =
      "Learned the parser lives in src/parse.ts. Changed src/parse.ts. Remaining: add tests.";
    const root = ThreadId.make("thread:rewind-summary");
    const withRewindSummaryHarness = <A, E, R>(
      name: string,
      adapter: Partial<
        Pick<
          Parameters<typeof makeTestAdapter>[0],
          | "failedRunOrdinals"
          | "interruptedRunOrdinals"
          | "failResumeOnce"
          | "holdRunOrdinal"
          | "holdFirstTurn"
          | "releaseFirstTurn"
          | "heldRunningToolCall"
          | "responseByRunOrdinal"
        >
      >,
      body: (input: {
        readonly capturedTurns: Ref.Ref<ReadonlyArray<CapturedTurn>>;
        readonly forkRequests: Ref.Ref<
          ReadonlyArray<ProviderAdapter.ProviderAdapterV2ForkThreadInput>
        >;
        readonly workspaceFile: string;
      }) => Effect.Effect<A, E, R>,
    ) =>
      Effect.gen(function* () {
        const cwd = yield* checkpointWorkspace(name);
        const workspaceFile = `${cwd}/rewind-summary.txt`;
        const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const forkRequests = yield* Ref.make<
          ReadonlyArray<ProviderAdapter.ProviderAdapterV2ForkThreadInput>
        >([]);
        const registry = ProviderAdapterRegistry.layerFromAdapters([
          makeTestAdapter({
            instanceId: CLAUDE_MODEL_SELECTION.instanceId,
            driver: CLAUDE_DRIVER,
            capabilities: ClaudeProviderCapabilitiesV2,
            modelSelection: CLAUDE_MODEL_SELECTION,
            responseByRunOrdinal: { 1: "Prefix reply", 2: "Later reply", 3: SUMMARY },
            ...adapter,
            capturedTurns,
            forkThread: (input) =>
              Effect.gen(function* () {
                const index = yield* Ref.getAndUpdate(forkRequests, (requests) => [
                  ...requests,
                  input,
                ]);
                const nativeId = `native-rewind-summary:${index.length}`;
                return {
                  ...input.sourceProviderThread,
                  appThreadId: input.targetThreadId,
                  id: ProviderThreadId.make(nativeId),
                  nativeThreadRef: { driver: CLAUDE_DRIVER, nativeId, strength: "strong" },
                  nativeConversationHeadRef: null,
                  firstRunOrdinal: null,
                  lastRunOrdinal: null,
                  handoffIds: [],
                  contextUsage: null,
                  forkedFrom: { providerThreadId: input.sourceProviderThread.id },
                };
              }),
          }),
          makeTestAdapter({
            instanceId: CODEX_MODEL_SELECTION.instanceId,
            driver: CODEX_DRIVER,
            capabilities: CodexProviderCapabilitiesV2,
            modelSelection: CODEX_MODEL_SELECTION,
            responseByRunOrdinal: {},
            capturedTurns,
          }),
        ]);
        return yield* body({ capturedTurns, forkRequests, workspaceFile }).pipe(
          Effect.provide(
            ThreadManagementService.layer.pipe(
              Layer.provideMerge(
                ProviderReplayHarness.layerWithRegistry(
                  {
                    name,
                    runtimePolicyOverride: {
                      cwd,
                      approvalPolicy: "never",
                      sandboxPolicy: {
                        type: "readOnly",
                        access: { type: "fullAccess" },
                        networkAccess: false,
                      },
                    },
                  },
                  registry,
                ),
              ),
              Layer.provide(ServerSettings.layerTest()),
              Layer.provide(
                CommandReceiptStore.layer.pipe(Layer.provide(SqlitePersistence.layerMemory)),
              ),
            ),
          ),
        );
      }).pipe(Effect.provide(NodeServices.layer));

    const setUpThread = Effect.fn("RewindSummaryTest.setUpThread")(function* (
      workspaceFile: string,
    ) {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("rewind-summary:create"),
        createdBy: "user",
        creationSource: "web",
        threadId: root,
        projectId,
        title: "Rewind with a summary",
        modelSelection: CLAUDE_MODEL_SELECTION,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: workspaceFile.slice(0, workspaceFile.lastIndexOf("/")),
      });
      yield* sendTo(root, "keep this prefix");
      yield* sendTo(root, "move this later turn");
      const fileSystem = yield* FileSystem.FileSystem;
      yield* fileSystem.writeFileString(workspaceFile, "Edited in the later turn.");
      const before = yield* orchestrator.getThreadProjection(root);
      const [prefixReply, laterReply] = before.visibleTurnItems.flatMap(({ item }) =>
        item.type === "assistant_message" ? [item] : [],
      );
      return { before, prefixReply: prefixReply!, laterReply: laterReply! };
    });
    const sendTo = Effect.fn("RewindSummaryTest.send")(function* (
      targetThreadId: ThreadId,
      text: string,
      overrides: Partial<
        Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>
      > = {},
    ) {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      yield* orchestrator.dispatch(
        unattributed({
          type: "message.dispatch",
          commandId: CommandId.make(`rewind-summary:send:${targetThreadId}:${text}`),
          origin: { kind: "user" },
          createdBy: "user",
          creationSource: "web",
          threadId: targetThreadId,
          messageId: MessageId.make(`rewind-summary:message:${targetThreadId}:${text}`),
          text,
          attachments: [],
          modelSelection: CLAUDE_MODEL_SELECTION,
          deliveryIntent: "auto",
          dispatchMode: { type: "start_immediately" },
          ...overrides,
        }),
      );
      yield* (yield* EffectWorker.OrchestrationEffectWorkerV2).drain();
      yield* waitForIdle(targetThreadId);
    });
    const conversation = (threadId: ThreadId) =>
      Orchestrator.OrchestratorV2.use((orchestrator) =>
        orchestrator
          .getTimelinePage(threadId, { view: "messages", limit: 20 })
          .pipe(
            Effect.map((page) =>
              page.items.flatMap(({ item }) =>
                item.type === "assistant_message" || item.type === "user_message"
                  ? [item.text]
                  : [],
              ),
            ),
          ),
      );
    const summaryHandoffs = (projection: OrchestrationV2ThreadProjection) =>
      projection.contextHandoffs.filter((handoff) => handoff.strategy === "checkpoint_summary");
    const rewindAfterPrefix = Effect.fn("RewindSummaryTest.rewindAfterPrefix")(function* (
      workspaceFile: string,
    ) {
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const { before, prefixReply } = yield* setUpThread(workspaceFile);
      return yield* threads.rewindWithSummary({
        threadId: root,
        runId: before.runs[0]!.id,
        replyMessageId: prefixReply.messageId,
        createdBy: "user",
        creationSource: "web",
      });
    });
    const pendingSummary = Effect.fn("RewindSummaryTest.pendingSummary")(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const [handoff] = summaryHandoffs(yield* orchestrator.getThreadProjection(root));
      return handoff?.status === "ready" && handoff.delivery === undefined;
    });

    it.live(
      "moves the later turns into an archive and sends the agent's summary once with the next message",
      () =>
        withRewindSummaryHarness(
          "rewind-summary",
          {},
          ({ capturedTurns, forkRequests, workspaceFile }) =>
            Effect.gen(function* () {
              const orchestrator = yield* Orchestrator.OrchestratorV2;
              const threads = yield* ThreadManagementService.ThreadManagementService;
              const { before, prefixReply } = yield* setUpThread(workspaceFile);

              const result = yield* threads.rewindWithSummary({
                threadId: root,
                runId: before.runs[0]!.id,
                replyMessageId: prefixReply.messageId,
                createdBy: "user",
                creationSource: "web",
              });

              assert.equal(result.summarizedTurns, 1);
              const request = (yield* Ref.get(capturedTurns))[2]!;
              assert.include(request.text, "Context rewind: summary of 1 turn");
              assert.include(request.text, 'your reply that begins "Prefix reply"');
              assert.include(request.text, "do not call tools");
              const main = yield* orchestrator.getThreadProjection(root);
              assert.deepEqual(yield* conversation(root), ["keep this prefix", "Prefix reply"]);
              assert.includeMembers(yield* conversation(result.archiveThreadId), [
                "move this later turn",
                "Later reply",
                SUMMARY,
              ]);
              assert.equal(
                yield* (yield* FileSystem.FileSystem).readFileString(workspaceFile),
                "Edited in the later turn.",
              );
              assert.equal(
                (yield* Ref.get(forkRequests))[0]?.providerTurnId,
                prefixReply.providerTurnId,
              );
              // What a client receives: the wire projection, not the stored row.
              const shown = projectThreadProjectionForWire(main).visibleTurnItems.flatMap(
                ({ item }) =>
                  item.type === "handoff" && item.strategy === "checkpoint_summary" ? [item] : [],
              );
              assert.deepEqual(
                shown.map((item) => [item.title, item.summary, item.runId]),
                [["Context rewind: summary of 1 turn", SUMMARY, before.runs[0]!.id]],
              );

              yield* sendTo(root, "continue from the prefix");
              const next = (yield* Ref.get(capturedTurns)).at(-1)!;
              assert.equal(next.providerThreadId, main.thread.activeProviderThreadId);
              assert.include(
                next.text,
                `Context rewind: summary of 1 turn\n\n${quotedText(SUMMARY)}\n\n`,
              );
              assert.include(next.text, "The turn after it was removed from your context");
              assert.include(next.text, "Files were not restored");
              assert.include(next.text, "continue from the prefix");
              const delivered = summaryHandoffs(yield* orchestrator.getThreadProjection(root));
              assert.equal(delivered[0]?.delivery?.status, "inline");

              yield* sendTo(root, "and again");
              assert.notInclude((yield* Ref.get(capturedTurns)).at(-1)!.text, SUMMARY);
              const after = yield* orchestrator.getThreadProjection(root);
              assert.isTrue(
                projectThreadProjectionForWire(after).visibleTurnItems.some(
                  ({ item }) => item.type === "handoff" && item.summary === SUMMARY,
                ),
              );
            }),
        ),
    );

    it.live.each(["fails", "is stopped"] as const)(
      "leaves the conversation as it was when the summary turn %s",
      (ending) =>
        Effect.gen(function* () {
          const started = yield* Deferred.make<void>();
          const release = yield* Deferred.make<void>();
          return yield* withRewindSummaryHarness(
            `rewind-summary-${ending === "fails" ? "failed" : "stopped"}`,
            ending === "fails"
              ? { failedRunOrdinals: new Set([3]) }
              : {
                  interruptedRunOrdinals: new Set([3]),
                  holdRunOrdinal: 3,
                  holdFirstTurn: started,
                  releaseFirstTurn: release,
                },
            ({ forkRequests, workspaceFile }) =>
              Effect.gen(function* () {
                const orchestrator = yield* Orchestrator.OrchestratorV2;
                const threads = yield* ThreadManagementService.ThreadManagementService;
                const { before, prefixReply } = yield* setUpThread(workspaceFile);

                const rewinding = yield* threads
                  .rewindWithSummary({
                    threadId: root,
                    runId: before.runs[0]!.id,
                    replyMessageId: prefixReply.messageId,
                    createdBy: "user",
                    creationSource: "web",
                  })
                  .pipe(Effect.flip, Effect.forkChild);
                if (ending === "is stopped") {
                  yield* Deferred.await(started);
                  const summaryRun = (yield* orchestrator.getThreadProjection(root)).runs.at(-1)!;
                  // What the composer's Stop button dispatches.
                  yield* orchestrator.dispatch({
                    type: "run.interrupt",
                    commandId: CommandId.make("rewind-summary:stop"),
                    threadId: root,
                    runId: summaryRun.id,
                  });
                  yield* Deferred.succeed(release, undefined);
                }
                const error = yield* Fiber.join(rewinding);

                assert.equal(error.reason, "summary-failed");
                const main = yield* orchestrator.getThreadProjection(root);
                assert.equal(
                  main.thread.activeProviderThreadId,
                  before.thread.activeProviderThreadId,
                );
                assert.lengthOf(yield* Ref.get(forkRequests), 0);
                assert.lengthOf(summaryHandoffs(main), 0);
                assert.includeMembers(yield* conversation(root), [
                  "move this later turn",
                  "Later reply",
                ]);
                assert.equal(
                  main.runs.at(-1)?.status,
                  ending === "fails" ? "failed" : "interrupted",
                );
              }),
          );
        }),
    );

    it.live("keeps the summary for the user's next message, not a scheduled turn", () =>
      withRewindSummaryHarness("rewind-summary-scheduled", {}, ({ capturedTurns, workspaceFile }) =>
        Effect.gen(function* () {
          yield* rewindAfterPrefix(workspaceFile);
          yield* sendTo(root, "scheduled check", {
            origin: { kind: "scheduled-task", title: "Nightly check" },
            createdBy: "system",
            creationSource: "server",
          });
          assert.notInclude((yield* Ref.get(capturedTurns)).at(-1)!.text, SUMMARY);
          assert.isTrue(yield* pendingSummary());

          yield* sendTo(root, "now the user writes");
          const next = (yield* Ref.get(capturedTurns)).at(-1)!;
          assert.include(next.text, SUMMARY);
          assert.include(next.text, "now the user writes");
          assert.isFalse(yield* pendingSummary());
        }),
      ),
    );

    it.live("keeps the summary out of a fresh context started with /clear", () =>
      withRewindSummaryHarness("rewind-summary-fresh", {}, ({ capturedTurns, workspaceFile }) =>
        Effect.gen(function* () {
          yield* rewindAfterPrefix(workspaceFile);
          yield* sendTo(root, "start over", { freshContext: true });
          assert.notInclude((yield* Ref.get(capturedTurns)).at(-1)!.text, SUMMARY);
          yield* sendTo(root, "and continue fresh");
          assert.notInclude((yield* Ref.get(capturedTurns)).at(-1)!.text, SUMMARY);
          assert.isTrue(yield* pendingSummary());
        }),
      ),
    );

    it.live("sends a newer summary when an older one waits on a conversation /clear left", () =>
      withRewindSummaryHarness(
        "rewind-summary-newer",
        {
          responseByRunOrdinal: {
            1: "Prefix reply",
            2: "Later reply",
            3: SUMMARY,
            4: "Fresh reply",
            6: "Second summary: the fresh plan lives in plan.md.",
          },
        },
        ({ capturedTurns, workspaceFile }) =>
          Effect.gen(function* () {
            const orchestrator = yield* Orchestrator.OrchestratorV2;
            const threads = yield* ThreadManagementService.ThreadManagementService;
            yield* rewindAfterPrefix(workspaceFile);
            yield* sendTo(root, "start over", { freshContext: true });
            yield* sendTo(root, "keep going fresh");
            const fresh = yield* orchestrator.getThreadProjection(root);
            const freshRun = fresh.runs.find((run) => run.ordinal === 4)!;
            const [freshReply] = fresh.turnItems.flatMap((item) =>
              item.type === "assistant_message" && item.runId === freshRun.id ? [item] : [],
            );
            yield* threads.rewindWithSummary({
              threadId: root,
              runId: freshRun.id,
              replyMessageId: freshReply!.messageId,
              createdBy: "user",
              creationSource: "web",
            });

            yield* sendTo(root, "after the second rewind");
            const next = (yield* Ref.get(capturedTurns)).at(-1)!;
            assert.include(next.text, "Second summary: the fresh plan lives in plan.md.");
            assert.notInclude(next.text, SUMMARY);
            assert.include(next.text, "after the second rewind");
          }),
      ),
    );

    it.live("carries the summary to another provider in that switch's history", () =>
      withRewindSummaryHarness("rewind-summary-switch", {}, ({ capturedTurns, workspaceFile }) =>
        Effect.gen(function* () {
          yield* rewindAfterPrefix(workspaceFile);
          yield* sendTo(root, "over to codex", { modelSelection: CODEX_MODEL_SELECTION });
          const switched = (yield* Ref.get(capturedTurns)).at(-1)!;
          assert.equal(switched.driver, CODEX_DRIVER);
          assert.include(
            switched.text,
            quotedText(`Context rewind: summary of 1 turn\n\n${SUMMARY}`),
          );
          assert.notInclude(switched.text, "move this later turn");
          // The continued Claude conversation has not seen it yet.
          assert.isTrue(yield* pendingSummary());
        }),
      ),
    );

    it.live("rebuilds a conversation whose resume fails without the archived turns", () =>
      Effect.gen(function* () {
        const failResumeOnce = yield* Ref.make(false);
        return yield* withRewindSummaryHarness(
          "rewind-summary-recovery",
          { failResumeOnce },
          ({ capturedTurns, workspaceFile }) =>
            Effect.gen(function* () {
              const { archiveThreadId } = yield* rewindAfterPrefix(workspaceFile);
              yield* sendTo(root, "continue from the prefix");
              const orchestrator = yield* Orchestrator.OrchestratorV2;
              // The split opened both conversations in one session; closing it makes the next
              // turn resume the native conversation.
              for (const threadId of [root, archiveThreadId]) {
                const projection = yield* orchestrator.getThreadProjection(threadId);
                const active = projection.providerThreads.find(
                  (thread) => thread.id === projection.thread.activeProviderThreadId,
                )!;
                yield* orchestrator.dispatch({
                  type: "provider-session.detach",
                  commandId: CommandId.make(`rewind-summary:detach:${threadId}`),
                  threadId,
                  providerSessionId: active.providerSessionId!,
                });
              }
              yield* (yield* EffectWorker.OrchestrationEffectWorkerV2).drain();
              yield* Ref.set(failResumeOnce, true);
              yield* sendTo(root, "after a lost session");
              const rebuilt = (yield* Ref.get(capturedTurns)).at(-1)!;
              assert.isFalse(yield* Ref.get(failResumeOnce));
              assert.include(rebuilt.text, "Prefix reply");
              assert.notInclude(rebuilt.text, "move this later turn");
              assert.notInclude(rebuilt.text, "Later reply");
              assert.equal(rebuilt.text.split(SUMMARY).length - 1, 1);
            }),
        );
      }),
    );

    it.live(
      "lets one of two simultaneous requests through and does not rewind after a steer joins its summary turn",
      () =>
        Effect.gen(function* () {
          const started = yield* Deferred.make<void>();
          const release = yield* Deferred.make<void>();
          return yield* withRewindSummaryHarness(
            "rewind-summary-steered",
            {
              holdRunOrdinal: 3,
              holdFirstTurn: started,
              releaseFirstTurn: release,
              // A running provider turn takes the steer into the summary run.
              heldRunningToolCall: { id: TurnItemId.make("rewind-summary:read"), toolName: "Read" },
            },
            ({ forkRequests, workspaceFile }) =>
              Effect.gen(function* () {
                const orchestrator = yield* Orchestrator.OrchestratorV2;
                const threads = yield* ThreadManagementService.ThreadManagementService;
                const { before, prefixReply } = yield* setUpThread(workspaceFile);
                const request = threads
                  .rewindWithSummary({
                    threadId: root,
                    runId: before.runs[0]!.id,
                    replyMessageId: prefixReply.messageId,
                    createdBy: "user",
                    creationSource: "web",
                  })
                  .pipe(Effect.flip);
                const both = yield* Effect.all([request, request], {
                  concurrency: "unbounded",
                }).pipe(Effect.forkChild);
                yield* Deferred.await(started);
                const summaryRun = (yield* orchestrator.getThreadProjection(root)).runs.at(-1)!;
                yield* orchestrator.dispatch({
                  type: "message.dispatch",
                  commandId: CommandId.make("rewind-summary:steer"),
                  origin: { kind: "user" },
                  createdBy: "user",
                  creationSource: "mobile",
                  threadId: root,
                  messageId: MessageId.make("rewind-summary:steer"),
                  text: "also check the docs",
                  attachments: [],
                  modelSelection: CLAUDE_MODEL_SELECTION,
                  deliveryIntent: "steer",
                  dispatchMode: { type: "steer_active", targetRunId: summaryRun.id },
                });
                yield* Deferred.succeed(release, undefined);

                const errors = yield* Fiber.join(both);
                assert.sameMembers(
                  errors.map((error) => error.message),
                  [
                    "A rewind with a summary is already running in this thread.",
                    "The summary is written, but the conversation changed before the rewind could apply, so nothing was rewound. The summary turn stays in the thread.",
                  ],
                );
                const after = yield* orchestrator.getThreadProjection(root);
                assert.equal(
                  after.messages.find((message) => message.id === "rewind-summary:steer")?.runId,
                  summaryRun.id,
                );
                assert.lengthOf(yield* Ref.get(forkRequests), 0);
                assert.lengthOf(summaryHandoffs(after), 0);
              }),
          );
        }),
    );

    it.live("refuses a reply with no later conversation before asking for a summary", () =>
      withRewindSummaryHarness("rewind-summary-refused", {}, ({ capturedTurns, workspaceFile }) =>
        Effect.gen(function* () {
          const threads = yield* ThreadManagementService.ThreadManagementService;
          const { before, laterReply } = yield* setUpThread(workspaceFile);

          const error = yield* threads
            .rewindWithSummary({
              threadId: root,
              runId: before.runs[1]!.id,
              replyMessageId: laterReply.messageId,
              createdBy: "user",
              creationSource: "web",
            })
            .pipe(Effect.flip);

          assert.equal(error.reason, "refused");
          assert.equal(error.message, "There is no later conversation to move.");
          assert.lengthOf(yield* Ref.get(capturedTurns), 2);
        }),
      ),
    );
  });

  describe("thread tool overrides", () => {
    const toolsThreadId = ThreadId.make("thread:tool-overrides");
    const wakeupAndConnectors: ThreadToolOverrides = {
      enabledBuiltinTools: ["ScheduleWakeup"],
      claudeAiConnectors: "on",
      omittedMcpServers: [],
    };
    const harness = (
      name: string,
      claude: Omit<
        Parameters<typeof makeTestAdapter>[0],
        "instanceId" | "driver" | "capabilities" | "modelSelection" | "responseByRunOrdinal"
      >,
    ) =>
      Effect.gen(function* () {
        const cwd = yield* checkpointWorkspace(name);
        return ProviderReplayHarness.layerWithRegistry(
          {
            name,
            runtimePolicyOverride: {
              cwd,
              approvalPolicy: "never",
              sandboxPolicy: {
                type: "readOnly",
                access: { type: "fullAccess" },
                networkAccess: false,
              },
            },
          },
          ProviderAdapterRegistry.layerFromAdapters([
            makeTestAdapter({
              ...claude,
              instanceId: CLAUDE_MODEL_SELECTION.instanceId,
              driver: CLAUDE_DRIVER,
              capabilities: ClaudeProviderCapabilitiesV2,
              modelSelection: CLAUDE_MODEL_SELECTION,
              responseByRunOrdinal: {},
            }),
            makeTestAdapter({
              instanceId: CODEX_MODEL_SELECTION.instanceId,
              driver: CODEX_DRIVER,
              capabilities: CodexProviderCapabilitiesV2,
              modelSelection: CODEX_MODEL_SELECTION,
              responseByRunOrdinal: {},
              capturedTurns: claude.capturedTurns,
            }),
          ]),
        );
      });
    const createThread = (threadId: ThreadId, modelSelection: ModelSelection) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make(`command:${threadId}:create`),
          threadId,
          projectId: ProjectId.make("project:tool-overrides"),
          title: "Tool overrides",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
        });
      });
    const sendTo = (
      threadId: ThreadId,
      key: string,
      dispatchMode: "start_immediately" | "queue_after_active" = "start_immediately",
    ) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const thread = (yield* orchestrator.getThreadProjection(threadId)).thread;
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          origin: { kind: "user" as const },
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make(`command:${threadId}:${key}`),
          threadId,
          messageId: MessageId.make(`message:${threadId}:${key}`),
          text: `Prompt ${key}`,
          attachments: [],
          modelSelection: thread.modelSelection,
          dispatchMode: { type: dispatchMode },
        });
      });
    const setTools = (threadId: ThreadId, key: string, toolOverrides: ThreadToolOverrides) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        return yield* orchestrator.dispatch({
          type: "thread.tool-overrides.set",
          commandId: CommandId.make(`command:${threadId}:tools:${key}`),
          threadId,
          toolOverrides,
        });
      });

    it.live("restarts an idle Claude session before the next message, with the new tools", () =>
      Effect.gen(function* () {
        const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const closedSessions = yield* Ref.make<ReadonlyArray<string>>([]);
        const layer = yield* harness("tool-overrides-idle", {
          capturedTurns,
          closedSessions,
          nativeThreadGeneration: yield* Ref.make(0),
        });
        yield* Effect.gen(function* () {
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          yield* createThread(toolsThreadId, CLAUDE_MODEL_SELECTION);
          yield* sendTo(toolsThreadId, "first");
          yield* worker.drain();
          const afterFirst = yield* waitForIdle(toolsThreadId);
          const session = afterFirst.providerSessions[0]!;
          assert.equal(session.status, "ready");

          yield* setTools(toolsThreadId, "on", wakeupAndConnectors);
          // A message sent right away is admitted, and its turn waits behind the detach effect.
          yield* sendTo(toolsThreadId, "second");
          yield* worker.drain();
          const afterSecond = yield* waitForIdle(toolsThreadId);
          assert.deepEqual(afterSecond.thread.toolOverrides, wakeupAndConnectors);
          assert.deepEqual(yield* Ref.get(closedSessions), [session.id]);
          // The old session had closed before the admitted turn started.
          assert.equal(
            (yield* Ref.get(capturedTurns)).find((turn) => turn.text === "Prompt second")
              ?.closedSessionsAtStart,
            1,
          );
          const notice = afterSecond.turnItems.find((item) => item.type === "system_notice");
          assert.deepInclude(notice, {
            runId: afterFirst.runs[0]!.id,
            level: "info",
            message:
              "Tools changed: ScheduleWakeup and claude.ai connectors on. This applies from the next message.",
          });

          // Unchanged values still restart the session, which picks up changed settings.
          yield* setTools(toolsThreadId, "again", wakeupAndConnectors);
          yield* sendTo(toolsThreadId, "third");
          yield* worker.drain();
          yield* waitForIdle(toolsThreadId);
          assert.lengthOf(yield* Ref.get(closedSessions), 2);

          const turns = yield* Ref.get(capturedTurns);
          assert.deepEqual(
            turns.map((turn) => [turn.text, turn.toolOverrides]),
            [
              ["Prompt first", undefined],
              ["Prompt second", wakeupAndConnectors],
              ["Prompt third", wakeupAndConnectors],
            ],
          );
          // Every turn resumes the same native conversation.
          assert.lengthOf(new Set(turns.map((turn) => turn.nativeThreadId)), 1);
        }).pipe(Effect.provide(layer));
      }),
    );

    it.live("refuses while a turn runs and stores nothing", () =>
      Effect.gen(function* () {
        const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const closedSessions = yield* Ref.make<ReadonlyArray<string>>([]);
        const started = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const layer = yield* harness("tool-overrides-busy", {
          capturedTurns,
          closedSessions,
          holdFirstTurn: started,
          releaseFirstTurn: release,
        });
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          yield* createThread(toolsThreadId, CLAUDE_MODEL_SELECTION);
          yield* sendTo(toolsThreadId, "first");
          yield* Deferred.await(started);
          const refused = yield* setTools(toolsThreadId, "busy", wakeupAndConnectors).pipe(
            Effect.flip,
          );
          assert.deepInclude(refused, {
            _tag: "OrchestratorThreadToolOverridesRejectedError",
            reason: "busy",
          });
          assert.include(refused.message, "Stop it or wait for it to finish");
          const unchanged = yield* orchestrator.getThreadProjection(toolsThreadId);
          assert.isUndefined(unchanged.thread.toolOverrides);
          assert.deepEqual(yield* Ref.get(closedSessions), []);
          yield* Deferred.succeed(release, undefined);
          yield* waitForIdle(toolsThreadId);
        }).pipe(Effect.provide(layer));
      }),
    );

    it.live("refuses while the session runs background work and stores nothing", () =>
      Effect.gen(function* () {
        const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const closedSessions = yield* Ref.make<ReadonlyArray<string>>([]);
        const backgroundWork = yield* Ref.make(false);
        const layer = yield* harness("tool-overrides-background", {
          capturedTurns,
          closedSessions,
          backgroundWork,
        });
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          yield* createThread(toolsThreadId, CLAUDE_MODEL_SELECTION);
          yield* sendTo(toolsThreadId, "first");
          yield* worker.drain();
          yield* waitForIdle(toolsThreadId);
          yield* Ref.set(backgroundWork, true);
          const refused = yield* setTools(toolsThreadId, "background", wakeupAndConnectors).pipe(
            Effect.flip,
          );
          assert.deepInclude(refused, {
            _tag: "OrchestratorThreadToolOverridesRejectedError",
            reason: "background-work",
          });
          assert.include(refused.message, "still running background agents or commands");
          yield* worker.drain();
          const unchanged = yield* orchestrator.getThreadProjection(toolsThreadId);
          assert.isUndefined(unchanged.thread.toolOverrides);
          assert.deepEqual(yield* Ref.get(closedSessions), []);
          assert.equal(unchanged.providerSessions[0]?.status, "ready");
        }).pipe(Effect.provide(layer));
      }),
    );

    it.live("keeps a held queued message, which then runs on the reloaded session", () =>
      Effect.gen(function* () {
        const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const closedSessions = yield* Ref.make<ReadonlyArray<string>>([]);
        const started = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const layer = yield* harness("tool-overrides-queued", {
          capturedTurns,
          closedSessions,
          holdFirstTurn: started,
          releaseFirstTurn: release,
          nativeThreadGeneration: yield* Ref.make(0),
        });
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          yield* createThread(toolsThreadId, CLAUDE_MODEL_SELECTION);
          yield* sendTo(toolsThreadId, "first");
          yield* Deferred.await(started);
          yield* sendTo(toolsThreadId, "queued", "queue_after_active");
          const [first, queued] = (yield* orchestrator.getThreadProjection(toolsThreadId)).runs;
          yield* orchestrator.dispatch({
            type: "run.interrupt",
            commandId: CommandId.make("command:tool-overrides-queued:interrupt"),
            threadId: toolsThreadId,
            runId: first!.id,
            holdQueue: true,
          });
          yield* Deferred.succeed(release, undefined);
          yield* worker.drain();
          const held = yield* orchestrator.getThreadProjection(toolsThreadId);
          assert.deepInclude(
            held.runs.find((run) => run.id === queued!.id),
            { status: "queued", queueHeld: true },
          );

          yield* setTools(toolsThreadId, "on", wakeupAndConnectors);
          yield* worker.drain();
          assert.deepInclude(
            (yield* orchestrator.getThreadProjection(toolsThreadId)).runs.find(
              (run) => run.id === queued!.id,
            ),
            { status: "queued", queueHeld: true },
          );
          yield* orchestrator.dispatch({
            type: "queue.resume",
            commandId: CommandId.make("command:tool-overrides-queued:resume"),
            threadId: toolsThreadId,
          });
          yield* worker.drain();
          const resumed = yield* waitForIdle(toolsThreadId);
          assert.equal(resumed.runs.find((run) => run.id === queued!.id)?.status, "completed");
          const turns = yield* Ref.get(capturedTurns);
          assert.deepEqual(turns.at(-1)?.toolOverrides, wakeupAndConnectors);
          assert.equal(turns.at(-1)?.nativeThreadId, turns[0]?.nativeThreadId);
        }).pipe(Effect.provide(layer));
      }),
    );

    it.live("stores omitted MCP servers but never Weavewing's own", () =>
      Effect.gen(function* () {
        const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
        const layer = yield* harness("tool-overrides-mcp", { capturedTurns });
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          yield* createThread(toolsThreadId, CLAUDE_MODEL_SELECTION);
          const refused = yield* setTools(toolsThreadId, "weave", {
            ...wakeupAndConnectors,
            omittedMcpServers: ["fixture-notes", "weave"],
          }).pipe(Effect.flip);
          assert.deepInclude(refused, {
            _tag: "OrchestratorThreadToolOverridesRejectedError",
            reason: "protected-mcp-server",
          });
          // A `__` in the name part would make Claude Code read the rule as a single tool's name.
          for (const [key, server] of [
            ["delimiter", "fixture__notes"],
            ["spaces", "fixture  notes"],
            ["weave-tool", "weave__thread_send"],
          ] as const) {
            const invalid = yield* setTools(toolsThreadId, key, {
              ...wakeupAndConnectors,
              omittedMcpServers: [server],
            }).pipe(Effect.flip);
            assert.deepInclude(invalid, {
              _tag: "OrchestratorThreadToolOverridesRejectedError",
              reason: "invalid-mcp-server",
            });
          }
          assert.isUndefined(
            (yield* orchestrator.getThreadProjection(toolsThreadId)).thread.toolOverrides,
          );
          const withServer = { ...wakeupAndConnectors, omittedMcpServers: ["fixture-notes"] };
          yield* setTools(toolsThreadId, "server", withServer);
          assert.deepEqual(
            (yield* orchestrator.getThreadProjection(toolsThreadId)).thread.toolOverrides,
            withServer,
          );
        }).pipe(Effect.provide(layer));
      }),
    );

    it.live(
      "stores the value without a reload when no session is live, and touches no other thread",
      () =>
        Effect.gen(function* () {
          const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
          const closedSessions = yield* Ref.make<ReadonlyArray<string>>([]);
          const layer = yield* harness("tool-overrides-no-session", {
            capturedTurns,
            closedSessions,
          });
          const childThreadId = ThreadId.make("thread:tool-overrides-child");
          yield* Effect.gen(function* () {
            const orchestrator = yield* Orchestrator.OrchestratorV2;
            const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
            yield* createThread(childThreadId, CLAUDE_MODEL_SELECTION);
            yield* sendTo(childThreadId, "child");
            yield* worker.drain();
            const child = yield* waitForIdle(childThreadId);

            yield* createThread(toolsThreadId, CLAUDE_MODEL_SELECTION);
            const result = yield* setTools(toolsThreadId, "fresh", wakeupAndConnectors);
            yield* worker.drain();
            assert.notInclude(
              result.storedEvents.map((stored) => stored.event.type),
              "provider-session.detached",
            );
            const stored = yield* orchestrator.getThreadProjection(toolsThreadId);
            assert.deepEqual(stored.thread.toolOverrides, wakeupAndConnectors);
            // Another thread, such as a delegated child, keeps its own session and defaults.
            const childAfter = yield* orchestrator.getThreadProjection(childThreadId);
            assert.isUndefined(childAfter.thread.toolOverrides);
            assert.deepEqual(yield* Ref.get(closedSessions), []);
            assert.equal(childAfter.providerSessions[0]?.id, child.providerSessions[0]?.id);
            assert.equal(childAfter.providerSessions[0]?.status, "ready");

            yield* sendTo(toolsThreadId, "first");
            yield* worker.drain();
            yield* waitForIdle(toolsThreadId);
            assert.deepEqual(
              (yield* Ref.get(capturedTurns)).at(-1)?.toolOverrides,
              wakeupAndConnectors,
            );
          }).pipe(Effect.provide(layer));
        }),
    );

    it.live(
      "rejects a non-Claude thread and drops the overrides on a switch to another provider",
      () =>
        Effect.gen(function* () {
          const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
          const layer = yield* harness("tool-overrides-provider", { capturedTurns });
          const codexThreadId = ThreadId.make("thread:tool-overrides-codex");
          yield* Effect.gen(function* () {
            const orchestrator = yield* Orchestrator.OrchestratorV2;
            yield* createThread(codexThreadId, CODEX_MODEL_SELECTION);
            const refused = yield* setTools(codexThreadId, "codex", wakeupAndConnectors).pipe(
              Effect.flip,
            );
            assert.deepInclude(refused, {
              _tag: "OrchestratorThreadToolOverridesRejectedError",
              reason: "unsupported-provider",
            });
            // Only Claude can leave a server out until the agent asks for it.
            const onRequest = yield* setTools(codexThreadId, "codex-on-request", {
              enabledBuiltinTools: [],
              claudeAiConnectors: "default",
              omittedMcpServers: [],
              onRequestMcpServers: ["datadog"],
            }).pipe(Effect.flip);
            assert.deepInclude(onRequest, { reason: "unsupported-provider" });
            assert.isUndefined(
              (yield* orchestrator.getThreadProjection(codexThreadId)).thread.toolOverrides,
            );

            yield* createThread(toolsThreadId, CLAUDE_MODEL_SELECTION);
            yield* setTools(toolsThreadId, "on", wakeupAndConnectors);
            yield* orchestrator.dispatch({
              type: "thread.model-selection.set",
              commandId: CommandId.make("command:tool-overrides-provider:switch"),
              threadId: toolsThreadId,
              modelSelection: CODEX_MODEL_SELECTION,
            });
            const switched = yield* orchestrator.getThreadProjection(toolsThreadId);
            assert.equal(switched.thread.providerInstanceId, CODEX_MODEL_SELECTION.instanceId);
            assert.isUndefined(switched.thread.toolOverrides);
          }).pipe(Effect.provide(layer));
        }),
    );
  });
});
