/**
 * One process's part of the provider-switch restart test. Each phase opens the same file-backed
 * database, does its step with synthetic adapters, prints one JSON line and exits.
 *
 * Usage: node ProviderSwitchRestart.phase.ts <phase> <stateDir> <cwd>
 */
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  ChatAttachmentId,
  CommandId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ThreadId,
  type OrchestrationV2Command,
} from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as SqlClient from "effect/sql/SqlClient";

import { createPendingAttachmentId } from "../../attachmentStore.ts";
import * as ServerConfig from "../../config.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as DocumentText from "../../provider/DocumentText.ts";
import { ThreadWorkspace } from "../../threadWorkspace/ThreadWorkspace.ts";
import { ClaudeProviderCapabilitiesV2 } from "../Adapters/ClaudeAdapterV2.ts";
import { CodexProviderCapabilitiesV2 } from "../Adapters/CodexAdapterV2.ts";
import * as CommandReceiptStore from "../CommandReceiptStore.ts";
import * as EffectWorker from "../EffectWorker.ts";
import * as Orchestrator from "../Orchestrator.ts";
import * as ProviderAdapterRegistry from "../ProviderAdapterRegistry.ts";
import * as ProviderSwitchConsent from "../ProviderSwitchConsent.ts";
import { projectThreadProjectionForWire } from "../WireProjection.ts";
import { CLAUDE_MODEL_SELECTION, CODEX_MODEL_SELECTION } from "./fixtures/shared.ts";
import * as ProviderReplayHarness from "./ProviderReplayHarness.ts";
import { unattributed } from "../../profiles/wordsOf.testkit.ts";
import { type CapturedTurn, makeTestAdapter, waitForIdle } from "./ScriptedSwitchAdapter.ts";

const RESTART_THREAD_ID = ThreadId.make("thread:switch-restart");
const projectId = ProjectId.make("project:switch-restart");
const answers = Object.fromEntries(
  [1, 2, 3, 4, 5, 6].map((run) => [run, `ANSWER-${run} ${"a".repeat(9_000)}`]),
);
const CODEX_WINDOW = 32_000;

const [phase, stateDir, cwd] = process.argv.slice(2) as [string, string, string];

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
  const registry = ProviderAdapterRegistry.layerFromAdapters([
    makeTestAdapter({
      instanceId: CLAUDE_MODEL_SELECTION.instanceId,
      driver: ProviderDriverKind.make("claudeAgent"),
      capabilities: ClaudeProviderCapabilitiesV2,
      modelSelection: CLAUDE_MODEL_SELECTION,
      responseByRunOrdinal: answers,
      capturedTurns,
    }),
    makeTestAdapter({
      instanceId: CODEX_MODEL_SELECTION.instanceId,
      driver: ProviderDriverKind.make("codex"),
      capabilities: CodexProviderCapabilitiesV2,
      modelSelection: CODEX_MODEL_SELECTION,
      responseByRunOrdinal: {},
      capturedTurns,
      readModelContextWindow: () => Effect.succeed(CODEX_WINDOW),
      cachedModelContextWindow: { tokens: CODEX_WINDOW, provisional: false },
    }),
  ]);
  const database = SqlitePersistence.layerFromPath(`${stateDir}/state.sqlite`).pipe(
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
  const restarting =
    phase === "deliver" ||
    phase === "resume" ||
    phase === "continue" ||
    phase === "deliver-unattended";
  const worker = phase === "seed" || restarting;
  const runtime = Layer.merge(
    ProviderReplayHarness.layerWithRegistry(
      {
        name: `switch-restart-${phase}`,
        runtimePolicyOverride: {
          cwd,
          approvalPolicy: "never",
          sandboxPolicy: { type: "readOnly" },
        },
      },
      registry,
      {
        databaseLayer: database,
        runEffectWorker: worker,
        // A restarted server requeues effects a stopped one left, like this approved turn start.
        recoverOnStartup: restarting,
        // A server update restart resends sends nobody was there to approve again.
        continueThreadsAfterServerUpdate: phase === "deliver-unattended",
      },
    ),
    Layer.merge(database, CommandReceiptStore.layer.pipe(Layer.provide(database))),
  );
  const send = (prompt: string): Extract<OrchestrationV2Command, { type: "message.dispatch" }> => ({
    type: "message.dispatch",
    commandId: CommandId.make(`switch-restart:${prompt}`),
    threadId: RESTART_THREAD_ID,
    messageId: MessageId.make(`switch-restart:${prompt}`),
    text: prompt,
    attachments: [],
    modelSelection: prompt.startsWith("Switch") ? CODEX_MODEL_SELECTION : CLAUDE_MODEL_SELECTION,
    origin: { kind: "user" },
    // An agent's MCP send is one nobody is there to approve again after a restart.
    createdBy: phase === "accept-mcp" ? "agent" : "user",
    creationSource: phase === "accept-mcp" ? "mcp" : "web",
    dispatchMode: { type: "start_immediately" },
    contextCarry: { mode: "whole" },
  });

  return yield* Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const sql = yield* SqlClient.SqlClient;
    const settle = Effect.gen(function* () {
      yield* waitForIdle(RESTART_THREAD_ID);
      yield* (yield* EffectWorker.OrchestrationEffectWorkerV2).drain();
    });
    switch (phase) {
      case "seed": {
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make("switch-restart-create"),
          threadId: RESTART_THREAD_ID,
          projectId,
          title: "Switch restart",
          modelSelection: CLAUDE_MODEL_SELECTION,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          createdBy: "user",
          creationSource: "web",
        });
        for (const run of [1, 2, 3, 4, 5, 6]) {
          yield* orchestrator.dispatch(unattributed(send(`Request ${run}`)));
          yield* settle;
        }
        return {};
      }
      case "repropose":
      case "accept-mcp":
      case "accept": {
        // A stable folder stands in for the server's attachment store across processes.
        const serverConfig = {
          ...(yield* ProviderReplayHarness.makeReplayServerConfig("switch-restart-accept")),
          attachmentsDir: `${stateDir}/attachments`,
        };
        if (phase === "repropose") {
          const again = yield* ProviderSwitchConsent.proposeProviderSwitch({
            command: { ...send("Switch 2") },
            planId: "restart-c",
          }).pipe(Effect.provideService(ServerConfig.ServerConfig, serverConfig));
          return { proposed: again.type };
        }
        const uploadId = createPendingAttachmentId()!;
        yield* fs.makeDirectory(serverConfig.attachmentsDir, { recursive: true });
        yield* fs.writeFile(`${serverConfig.attachmentsDir}/${uploadId}.png`, new Uint8Array([1]));
        const command = {
          ...send("Switch 1"),
          attachments: [
            {
              type: "image" as const,
              id: ChatAttachmentId.make(uploadId),
              name: "upload.png",
              mimeType: "image/png",
              sizeBytes: 1,
            },
          ],
        };
        const proposed = yield* ProviderSwitchConsent.proposeProviderSwitch({
          command,
          planId: "restart-a",
        }).pipe(Effect.provideService(ServerConfig.ServerConfig, serverConfig));
        yield* ProviderSwitchConsent.dispatchApprovedProviderSwitch({
          command,
          planId: "restart-a",
          revisedPlanId: "restart-b",
        }).pipe(
          Effect.provideService(ServerConfig.ServerConfig, serverConfig),
          Effect.provide(
            Layer.mergeAll(
              DocumentText.layer.pipe(Layer.provide(NodeServices.layer)),
              Layer.mock(ThreadWorkspace)({}),
            ),
          ),
        );
        return { proposed: proposed.type };
      }
      case "mutate-source": {
        // Synthetic tampering: an earlier request reads differently now.
        yield* sql`
          UPDATE orchestration_v2_projection_messages
          SET payload_json = json_set(payload_json, '$.text', 'Request 2, edited')
          WHERE thread_id = ${RESTART_THREAD_ID} AND message_id = ${"switch-restart:Request 2"}
        `;
        yield* sql`
          UPDATE orchestration_v2_projection_turn_items
          SET payload_json = json_set(payload_json, '$.text', 'Request 2, edited')
          WHERE thread_id = ${RESTART_THREAD_ID}
            AND json_extract(payload_json, '$.text') = 'Request 2'
        `;
        return {};
      }
      case "edit-held": {
        const held = (yield* orchestrator.getThreadProjection(RESTART_THREAD_ID)).runs.at(-1)!;
        const edited = yield* orchestrator
          .dispatch({
            type: "queued-run.edit",
            byUser: true,
            commandId: CommandId.make("switch-restart-edit"),
            threadId: RESTART_THREAD_ID,
            runId: held.id,
            text: "Switch 1, edited",
          })
          .pipe(Effect.exit);
        return { codexTurns: [], editRefused: edited._tag === "Failure" };
      }
      case "mutate-payload": {
        yield* orchestrator.dispatch({
          type: "thread.metadata.update",
          commandId: CommandId.make("switch-restart-compaction"),
          threadId: RESTART_THREAD_ID,
          compactionOverride: {
            instanceId: CODEX_MODEL_SELECTION.instanceId,
            value: { driver: "codex", limit: 20_000, scope: "total" },
          },
        });
        return {};
      }
      case "inspect":
      case "continue":
      case "resume":
      case "deliver-unattended":
      case "deliver": {
        if (phase === "continue") {
          // Resume the refused switch as a new run that continues it.
          const before = yield* orchestrator.getThreadProjection(RESTART_THREAD_ID);
          const refused = before.runs.at(-1)!;
          const continued = yield* orchestrator
            .dispatch(
              unattributed({
                ...send("Switch 1"),
                commandId: CommandId.make(`switch-restart-continue:${process.pid}`),
                messageId: MessageId.make(`switch-restart-continue:${process.pid}`),
                manualContinuationOfRunId: refused.id,
              }),
            )
            .pipe(Effect.exit);
          if (continued._tag === "Failure") return { codexTurns: [], continueRefused: true };
        }
        if (phase === "resume") {
          yield* orchestrator.dispatch({
            type: "queue.resume",
            commandId: CommandId.make(`switch-restart-resume:${process.pid}`),
            threadId: RESTART_THREAD_ID,
          });
        }
        if (phase !== "inspect") yield* settle;
        const projection = yield* orchestrator.getThreadProjection(RESTART_THREAD_ID);
        const codexTurns = (yield* Ref.get(capturedTurns)).filter(
          (turn) => turn.driver === "codex",
        );
        const switchRun = projection.runs.at(-1);
        const error = projection.turnItems.find(
          (item) => item.runId === switchRun?.id && item.type === "error",
        );
        const record = projection.contextHandoffs.find(
          (handoff) => handoff.history?.carry !== undefined,
        );
        return {
          codexTurns: codexTurns.map((turn) => ({
            text: turn.text,
            attachments: turn.attachments.map((attachment) => attachment.id),
          })),
          switchRunStatus: switchRun?.status,
          error: error?.type === "error" ? error.failure.message : undefined,
          delivered: record?.delivery?.status,
          ownsRecord: record !== undefined && switchRun?.contextHandoffId === record.id,
          modelSwitchBadges: projection.turnItems.filter(
            (item) =>
              item.runId === switchRun?.id &&
              item.type === "user_message" &&
              item.modelSwitch !== undefined,
          ).length,
          switchRecords: projection.contextHandoffs.filter(
            (handoff) => handoff.history?.carry !== undefined,
          ).length,
          coveredItems: projection.turnItems.flatMap((item) =>
            item.runId === switchRun?.id && "carry" in item && item.carry !== undefined
              ? [item.carry.coveredItems]
              : [],
          ),
          // The stored run keeps the approval; the copy clients receive never does.
          runBound: switchRun?.approvedSwitch !== undefined,
          wireBound:
            projectThreadProjectionForWire(projection).runs.at(-1)?.approvedSwitch !== undefined,
        };
      }
      default:
        return yield* Effect.die(`Unknown phase ${phase}`);
    }
  }).pipe(Effect.provide(runtime));
});

const result = await Effect.runPromise(
  program.pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);
process.stdout.write(`${JSON.stringify(result)}\n`);
