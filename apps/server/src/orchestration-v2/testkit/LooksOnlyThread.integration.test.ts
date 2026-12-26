import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  MessageId,
  type ModelSelection,
  type OrchestrationV2ProviderCapabilities,
  ProjectId,
  ProviderDriverKind,
  ThreadId,
} from "@weave/contracts";
import { checkpointWorkspace } from "@weave/provider-testing/replayWorkspace";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as TextGeneration from "../../textGeneration/TextGeneration.ts";
import { ClaudeProviderCapabilitiesV2 } from "../Adapters/ClaudeAdapterV2.ts";
import { CodexProviderCapabilitiesV2 } from "../Adapters/CodexAdapterV2.ts";
import * as Orchestrator from "../Orchestrator.ts";
import * as ProviderAdapterRegistry from "../ProviderAdapterRegistry.ts";
import { CLAUDE_MODEL_SELECTION, CODEX_MODEL_SELECTION } from "./fixtures/shared.ts";
import * as ProviderReplayHarness from "./ProviderReplayHarness.ts";
import { type CapturedTurn, makeTestAdapter, waitForIdle } from "./ScriptedSwitchAdapter.ts";

const threadId = ThreadId.make("thread:looks-only");
const forkId = ThreadId.make("thread:looks-only-fork");

const READ_ONLY_TURN = {
  runtimeMode: "approval-required",
  interactionMode: "default",
  approvalPolicy: "never",
  sandboxPolicy: { type: "readOnly", networkAccess: false },
  disableNativeSubagents: true,
  looksOnly: true,
  readOnlyRoots: ["/evidence"],
} as const;

it.live(
  "keeps a looks-only thread read-only through a mode change, a provider switch, a restart and a fork",
  () =>
    Effect.gen(function* () {
      const cwd = yield* checkpointWorkspace("looks-only");
      const fs = yield* FileSystem.FileSystem;
      const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "weave-looks-only-" });
      const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
      const adapter = (
        modelSelection: ModelSelection,
        driver: string,
        capabilities: OrchestrationV2ProviderCapabilities,
      ) =>
        makeTestAdapter({
          instanceId: modelSelection.instanceId,
          driver: ProviderDriverKind.make(driver),
          capabilities,
          modelSelection,
          responseByRunOrdinal: {},
          capturedTurns,
        });
      let summaries = 0;
      // Each use opens the stored database again, as a restarted server does.
      const server = (name: string) =>
        ProviderReplayHarness.layerWithRegistry(
          { name: `looks-only-${name}` },
          ProviderAdapterRegistry.layerFromAdapters([
            adapter(CLAUDE_MODEL_SELECTION, "claudeAgent", ClaudeProviderCapabilitiesV2),
            adapter(CODEX_MODEL_SELECTION, "codex", CodexProviderCapabilitiesV2),
          ]),
          {
            databaseLayer: SqlitePersistence.layerFromPath(`${stateDir}/state.sqlite`).pipe(
              Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
            ),
            recoverOnStartup: name === "restarted",
            textGenerationLayer: Layer.mock(TextGeneration.TextGeneration)({
              generateMessageSummary: () =>
                Effect.sync(() => {
                  summaries += 1;
                  return { summary: "A summary." };
                }),
            }),
          },
        );
      const send = (target: ThreadId, text: string, modelSelection: ModelSelection) =>
        Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make(`looks-only:${text}`),
            threadId: target,
            messageId: MessageId.make(`looks-only:${text}`),
            text,
            attachments: [],
            modelSelection,
            origin: { kind: "user" },
            createdBy: "user",
            creationSource: "web",
            dispatchMode: { type: "start_immediately" },
            ...(text === "After a restart" ? { contextCarry: { mode: "summary" } as const } : {}),
          });
          const projection = yield* waitForIdle(target);
          const turn = (yield* Ref.get(capturedTurns)).at(-1);
          assert.equal(turn?.threadId, target);
          assert.deepInclude(turn?.runtimePolicy, READ_ONLY_TURN, text);
          return { projection, driver: turn?.driver };
        });

      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make("looks-only:create"),
          threadId,
          projectId: ProjectId.make("project:looks-only"),
          title: "Looks only",
          modelSelection: CODEX_MODEL_SELECTION,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: cwd,
          looksOnly: { readablePaths: ["/evidence"] },
          createdBy: "system",
          creationSource: "server",
        });
        assert.equal((yield* send(threadId, "First", CODEX_MODEL_SELECTION)).driver, "codex");

        yield* orchestrator.dispatch({
          type: "thread.runtime-mode.set",
          commandId: CommandId.make("looks-only:auto"),
          threadId,
          runtimeMode: "auto-accept-edits",
        });
        yield* orchestrator.dispatch({
          type: "thread.runtime-mode.set",
          commandId: CommandId.make("looks-only:full"),
          threadId,
          runtimeMode: "full-access",
        });
        yield* orchestrator.dispatch({
          type: "thread.metadata.update",
          commandId: CommandId.make("looks-only:rename"),
          threadId,
          title: "Renamed",
        });
        yield* send(threadId, "After a mode change", CODEX_MODEL_SELECTION);
      }).pipe(Effect.provide(server("first")));

      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const switched = yield* send(threadId, "After a restart", CLAUDE_MODEL_SELECTION);
        assert.equal(switched.driver, "claudeAgent");
        // Writing a summary would run a provider outside the thread's lock.
        assert.equal(summaries, 0);
        assert.deepEqual(switched.projection.thread.looksOnly, { readablePaths: ["/evidence"] });

        yield* orchestrator.dispatch({
          type: "thread.fork",
          commandId: CommandId.make("looks-only:fork"),
          sourceThreadId: threadId,
          targetThreadId: forkId,
          sourcePoint: { type: "latest_stable" },
          createdBy: "user",
          creationSource: "web",
        });
        const forked = yield* send(forkId, "In the fork", CLAUDE_MODEL_SELECTION);
        assert.deepEqual(forked.projection.thread.looksOnly, { readablePaths: ["/evidence"] });
      }).pipe(Effect.provide(server("restarted")));

      // A hidden checkpoint is a write to the repository it looks at.
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const refs = yield* spawner.string(
        ChildProcess.make("git", ["for-each-ref", "--format=%(refname)"], { cwd }),
      );
      assert.notInclude(refs, "checkpoint");
      assert.notInclude(refs, "refs/weave");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
