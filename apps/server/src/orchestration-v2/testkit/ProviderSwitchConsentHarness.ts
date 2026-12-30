/** A real provider switch consent service over replay storage, for service and RPC tests. */
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  ChatAttachmentId,
  CommandId,
  MessageId,
  type ModelSelection,
  type OrchestrationV2Command,
  type OrchestrationV2ThreadProjection,
  type RunId,
  TurnItemId,
  ProjectId,
  ProviderDriverKind,
  ThreadId,
} from "@weave/contracts";
import { checkpointWorkspace } from "@weave/provider-testing/replayWorkspace";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as SqlClient from "effect/sql/SqlClient";

import { createPendingAttachmentId } from "../../attachmentStore.ts";
import * as ServerConfig from "../../config.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ThreadRecord from "../../threadRecord/ThreadRecord.ts";
import * as DocumentText from "../../provider/DocumentText.ts";
import { ThreadWorkspace } from "../../threadWorkspace/ThreadWorkspace.ts";
import { ClaudeProviderCapabilitiesV2 } from "../Adapters/ClaudeAdapterV2.ts";
import { CodexProviderCapabilitiesV2 } from "../Adapters/CodexAdapterV2.ts";
import * as CommandReceiptStore from "../CommandReceiptStore.ts";
import * as EffectWorker from "../EffectWorker.ts";
import * as EventSink from "../EventSink.ts";
import * as Orchestrator from "../Orchestrator.ts";
import { readPendingProviderSwitch } from "../PendingProviderSwitch.ts";
import * as ProviderAdapterRegistry from "../ProviderAdapterRegistry.ts";
import * as ProviderSwitchConsentService from "../ProviderSwitchConsentService.ts";
import { actingFor, theUser } from "../../profiles/callerHome.ts";
import { CLAUDE_MODEL_SELECTION, CODEX_MODEL_SELECTION } from "./fixtures/shared.ts";
import * as ProviderReplayHarness from "./ProviderReplayHarness.ts";
import { unattributed } from "../../profiles/wordsOf.testkit.ts";
import { type CapturedTurn, makeTestAdapter, waitForIdle } from "./ScriptedSwitchAdapter.ts";

export const threadId = ThreadId.make("thread:switch-consent-service");
const projectId = ProjectId.make("project:switch-consent-service");
const answers = Object.fromEntries(
  [1, 2, 3, 4, 5, 6].map((run) => [run, `ANSWER-${run} ${"a".repeat(9_000)}`]),
);
const CODEX_WINDOW = 32_000;

export type SwitchCommand = Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>;

export const send = (text: string, modelSelection: ModelSelection): SwitchCommand => ({
  type: "message.dispatch",
  commandId: CommandId.make(`switch-consent:${text}`),
  threadId,
  messageId: MessageId.make(`switch-consent:${text}`),
  text,
  attachments: [],
  modelSelection,
  origin: { kind: "user" },
  createdBy: "user",
  creationSource: "web",
  dispatchMode: { type: "start_immediately" },
  contextCarry: { mode: "whole" },
});

/**
 * The latest run is the one that ended last. A virtual machine can set its clock back by half a
 * second, longer than these runs take, so a later run would seem to end first.
 */
const neverBackwards = (clock: Clock.Clock): Clock.Clock => {
  let latest = 0;
  const now = () => (latest = Math.max(latest, clock.currentTimeMillisUnsafe()));
  return {
    currentTimeMillisUnsafe: now,
    currentTimeMillis: Effect.sync(now),
    currentTimeNanosUnsafe: () => clock.currentTimeNanosUnsafe(),
    currentTimeNanos: clock.currentTimeNanos,
    monotonicTimeNanosUnsafe: () => clock.monotonicTimeNanosUnsafe(),
    monotonicTimeNanos: clock.monotonicTimeNanos,
    sleep: (duration) => clock.sleep(duration),
  };
};

/**
 * Runs `body` against the real consent service over replay storage, after six Claude turns whose
 * answers leave a 32k Codex window unable to carry the whole history.
 */
export const withConsent = <A, E, R>(
  name: string,
  body: (harness: {
    readonly consent: ProviderSwitchConsentService.ProviderSwitchConsentService["Service"];
    readonly provide: <B, F>(
      effect: Effect.Effect<B, F, ProviderSwitchConsentService.ProviderSwitchSendServices>,
    ) => Effect.Effect<B, F>;
    readonly upload: () => Effect.Effect<SwitchCommand["attachments"][number]>;
    readonly uploads: Effect.Effect<{ readonly pending: number; readonly claimed: number }>;
    readonly codexTurns: Effect.Effect<ReadonlyArray<CapturedTurn>>;
    readonly messages: Effect.Effect<ReadonlyArray<string>>;
    readonly getTurnItem: Orchestrator.OrchestratorV2Shape["getTurnItem"];
    readonly pending: ReturnType<typeof readPendingProviderSwitch>;
    /** Codex compacts at `limit` tokens, so history approved under the 32k window may not fit. */
    readonly lowerCodexWindow: (limit?: number) => Effect.Effect<void>;
    readonly settle: Effect.Effect<void>;
    /** The sixth run, when the user stopped it. */
    readonly stoppedRunId: RunId | undefined;
    readonly projection: Effect.Effect<OrchestrationV2ThreadProjection>;
    readonly claudeTurns: Effect.Effect<ReadonlyArray<CapturedTurn>>;
    /** A send without consent, as clients sent before previews. */
    readonly dispatch: (
      command: SwitchCommand,
    ) => Effect.Effect<
      void,
      Orchestrator.OrchestratorV2Error | Orchestrator.OrchestratorDispatchError
    >;
    readonly planSwitch: (
      command: SwitchCommand,
    ) => Effect.Effect<
      unknown,
      Orchestrator.OrchestratorV2Error | Orchestrator.OrchestratorDispatchError
    >;
  }) => Effect.Effect<A, E, R>,
  options: {
    /**
     * The user stops the sixth run: before its provider accepted the prompt (`unsent`), or while
     * it was running (`accepted`).
     */
    readonly stopLastRun?: "unsent" | "accepted";
    /** Another send queues behind the sixth run before the user stops it. */
    readonly queueBehindStop?: boolean;
    /** The sixth request's text; `Request 6` by default. */
    readonly lastRequestText?: string;
    /** A thread record every ordinary prompt carries. */
    readonly recordText?: string;
    /** Codex continues a stopped turn natively; otherwise only its history can carry it. */
    readonly codexResumesTurns?: boolean;
    /**
     * The first two runs go to Codex, which reports this much of its 32k window used, so a
     * later switch back resumes that native conversation.
     */
    readonly codexFirstUsedTokens?: number;
  } = {},
) =>
  Effect.gen(function* () {
    const cwd = yield* checkpointWorkspace(`switch-consent-${name}`);
    const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
    const lastRunHeld = yield* Deferred.make<void>();
    const registry = ProviderAdapterRegistry.layerFromAdapters([
      makeTestAdapter({
        instanceId: CLAUDE_MODEL_SELECTION.instanceId,
        driver: ProviderDriverKind.make("claudeAgent"),
        capabilities: ClaudeProviderCapabilitiesV2,
        modelSelection: CLAUDE_MODEL_SELECTION,
        responseByRunOrdinal: answers,
        capturedTurns,
        ...(options.stopLastRun === undefined
          ? {}
          : {
              holdRunOrdinal: 6,
              holdFirstTurn: lastRunHeld,
              ...(options.stopLastRun === "accepted"
                ? {
                    heldRunningToolCall: {
                      id: TurnItemId.make("switch-consent:held-tool"),
                      toolName: "work",
                    },
                  }
                : {}),
            }),
      }),
      makeTestAdapter({
        instanceId: CODEX_MODEL_SELECTION.instanceId,
        driver: ProviderDriverKind.make("codex"),
        capabilities: CodexProviderCapabilitiesV2,
        modelSelection: CODEX_MODEL_SELECTION,
        responseByRunOrdinal: {},
        capturedTurns,
        readModelContextWindow: () => Effect.succeed(CODEX_WINDOW),
        resumesTurns: options.codexResumesTurns === true,
        ...(options.codexFirstUsedTokens === undefined
          ? {}
          : {
              canReuseContextUsage: () => true,
              tokenUsageByRunOrdinal: {
                2: { usedTokens: options.codexFirstUsedTokens, maxTokens: CODEX_WINDOW },
              },
            }),
        cachedModelContextWindow: { tokens: CODEX_WINDOW, provisional: false },
      }),
    ]);
    const database = SqlitePersistence.layerMemory;
    const runtime = Layer.merge(
      ProviderReplayHarness.layerWithRegistry(
        {
          name: `switch-consent-${name}`,
          runtimePolicyOverride: {
            cwd,
            approvalPolicy: "never",
            sandboxPolicy: { type: "readOnly" },
          },
        },
        registry,
        {
          databaseLayer: database,
          ...(options.recordText === undefined
            ? {}
            : {
                threadRecordLayer: Layer.mock(ThreadRecord.ThreadRecord)({
                  promptDeliveryState: () =>
                    Effect.succeed({
                      covered: null,
                      latest: 0,
                      guidanceCovered: null,
                      guidanceDigest: null,
                      recordFingerprint: null,
                    }),
                  promptRecord: () =>
                    Effect.succeed({
                      text: options.recordText!,
                      standing: options.recordText!,
                      exceptions: "",
                      fingerprint: "record",
                      ended: "",
                    }),
                  notePromptDelivery: () => Effect.void,
                  noteGuidanceDelivery: () => Effect.void,
                }),
              }),
        },
      ),
      Layer.merge(database, CommandReceiptStore.layer.pipe(Layer.provide(database))),
    );
    const serverConfig = yield* ProviderReplayHarness.makeReplayServerConfig(
      `switch-consent-${name}`,
    );
    const fs = yield* FileSystem.FileSystem;
    return yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const consent = yield* ProviderSwitchConsentService.ProviderSwitchConsentService;
      const settle = Effect.gen(function* () {
        yield* waitForIdle(threadId);
        yield* worker.drain();
      });
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("switch-consent-create"),
        threadId,
        projectId,
        title: "Switch consent",
        modelSelection: CLAUDE_MODEL_SELECTION,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      for (const run of [1, 2, 3, 4, 5, 6]) {
        yield* orchestrator.dispatch(
          unattributed(
            send(
              run === 6 && options.lastRequestText !== undefined
                ? options.lastRequestText
                : `Request ${run}`,
              options.codexFirstUsedTokens !== undefined && run <= 2
                ? CODEX_MODEL_SELECTION
                : CLAUDE_MODEL_SELECTION,
            ),
          ),
        );
        if (run === 6 && options.stopLastRun !== undefined) yield* Deferred.await(lastRunHeld);
        else yield* settle;
      }
      if (options.queueBehindStop === true) {
        yield* orchestrator.dispatch(
          unattributed({
            ...send("Queued request", CLAUDE_MODEL_SELECTION),
            dispatchMode: { type: "queue_after_active" },
          }),
        );
      }
      let stoppedRunId: RunId | undefined;
      if (options.stopLastRun !== undefined) {
        stoppedRunId = (yield* orchestrator.getThreadProjection(threadId)).runs.find(
          (candidate) => candidate.ordinal === 6,
        )!.id;
        yield* orchestrator.dispatch({
          type: "run.interrupt",
          commandId: CommandId.make("switch-consent-stop"),
          threadId,
          runId: stoppedRunId,
          // As a client's Stop sends it.
          holdQueue: true,
        });
        yield* settle;
      }
      const storedUploads = fs
        .readDirectory(serverConfig.attachmentsDir)
        .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
      const services = yield* Effect.context<
        SqlClient.SqlClient | Orchestrator.OrchestratorV2 | EventSink.EventSinkV2
      >();
      return yield* body({
        consent,
        provide: (effect) =>
          effect.pipe(
            Effect.provideService(ServerConfig.ServerConfig, serverConfig),
            Effect.provide(
              Layer.mergeAll(
                DocumentText.layer.pipe(Layer.provide(NodeServices.layer)),
                NodeServices.layer,
                Layer.mock(ThreadWorkspace)({}),
              ),
            ),
            // The app's requests arrive as the user's, and the service keeps services of its start.
            actingFor(theUser),
          ),
        upload: () =>
          Effect.gen(function* () {
            const id = createPendingAttachmentId()!;
            yield* fs.writeFile(`${serverConfig.attachmentsDir}/${id}.png`, new Uint8Array([1]));
            return {
              type: "image" as const,
              id: ChatAttachmentId.make(id),
              name: "upload.png",
              mimeType: "image/png",
              sizeBytes: 1,
            };
          }).pipe(Effect.orDie),
        uploads: storedUploads.pipe(
          Effect.map((names) => ({
            pending: names.filter((file) => file.startsWith("pending-")).length,
            claimed: names.filter((file) => !file.startsWith("pending-")).length,
          })),
        ),
        codexTurns: Ref.get(capturedTurns).pipe(
          Effect.map((turns) => turns.filter((turn) => turn.driver === "codex")),
        ),
        messages: orchestrator.getThreadProjection(threadId).pipe(
          Effect.map((projection) => projection.messages.map((message) => message.text)),
          Effect.orDie,
        ),
        getTurnItem: orchestrator.getTurnItem,
        pending: readPendingProviderSwitch(threadId).pipe(Effect.provideContext(services)),
        // History the approval was sized for no longer fits once Codex compacts at 20k.
        lowerCodexWindow: (limit = 20_000) =>
          orchestrator
            .dispatch({
              type: "thread.metadata.update",
              commandId: CommandId.make(`switch-consent-compaction:${limit}`),
              threadId,
              compactionOverride: {
                instanceId: CODEX_MODEL_SELECTION.instanceId,
                value: { driver: "codex", limit, scope: "total" },
              },
            })
            .pipe(Effect.asVoid, Effect.orDie),
        settle: settle.pipe(Effect.provideContext(services), Effect.orDie),
        stoppedRunId,
        dispatch: (command) => orchestrator.dispatch(unattributed(command)).pipe(Effect.asVoid),
        planSwitch: (command) => orchestrator.planProviderSwitch(command),
        projection: orchestrator.getThreadProjection(threadId).pipe(Effect.orDie),
        claudeTurns: Ref.get(capturedTurns).pipe(
          Effect.map((turns) => turns.filter((turn) => turn.driver === "claudeAgent")),
        ),
      });
    }).pipe(Effect.provide(Layer.provideMerge(ProviderSwitchConsentService.layer, runtime)));
  }).pipe(
    Effect.updateService(Clock.Clock, neverBackwards),
    Effect.scoped,
    Effect.provide(NodeServices.layer),
  );
