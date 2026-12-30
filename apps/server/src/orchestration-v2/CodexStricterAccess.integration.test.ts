import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CodexSettings,
  CommandId,
  MessageId,
  type OrchestrationV2DomainEvent,
  ProjectId,
  ThreadId,
} from "@weave/contracts";
import * as IdAllocator from "@weave/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@weave/provider-core/server/McpProviderSessions";
import { checkpointWorkspace } from "@weave/provider-testing/replayWorkspace";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as CodexAdapterV2 from "./Adapters/CodexAdapterV2.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";
import { makeScriptedCodex } from "./testkit/ScriptedCodex.ts";

const settings = Schema.decodeSync(CodexSettings)({});
const threadId = ThreadId.make("thread:codex-stricter-access");
const nativeThreadId = "codex-stricter-native-thread";
const modelSelection = { instanceId: CodexAdapterV2.CODEX_DEFAULT_INSTANCE_ID, model: "gpt-5.4" };

it.live.each([
  { name: "Codex archives it", replyLost: false },
  { name: "an earlier archive went through without its reply", replyLost: true },
] as const)("reloads a Codex thread before its first stricter turn when $name", ({ replyLost }) =>
  Effect.gen(function* () {
    const cwd = yield* checkpointWorkspace("codex-stricter-access");
    let archived = false;
    const codex = yield* makeScriptedCodex({
      nativeThreadId,
      refuse: (method) => {
        if (method === "thread/archive") {
          if (archived) return `no rollout found for thread id ${nativeThreadId}`;
          archived = true;
        }
        if (method === "thread/unarchive") archived = false;
        if (method === "thread/resume" && archived)
          return `session ${nativeThreadId} is archived. Run codex unarchive first.`;
        return undefined;
      },
    });
    const adapter = yield* CodexAdapterV2.makeCodexAdapterV2({
      instanceId: modelSelection.instanceId,
      settings,
      environment: {},
      clientFactory: { open: () => Effect.succeed(codex.client) },
      digest: yield* Digest.Digest,
      fileSystem: yield* FileSystem.FileSystem,
      idAllocator: yield* IdAllocator.IdAllocatorV2,
      serverConfig: yield* ProviderReplayHarness.makeReplayServerConfig(
        "codex-stricter-access",
      ).pipe(Effect.orDie),
    });
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const until = <A, E, R>(
        matches: (event: OrchestrationV2DomainEvent) => boolean,
        action: Effect.Effect<A, E, R>,
      ) =>
        Effect.gen(function* () {
          const seen = yield* orchestrator.streamDomainEvents.pipe(
            Stream.filter(matches),
            Stream.take(1),
            Stream.runDrain,
            Effect.forkScoped({ startImmediately: true }),
          );
          yield* action;
          yield* worker.drain();
          yield* Fiber.join(seen);
          yield* worker.drain();
        });
      const turnRuns = (event: OrchestrationV2DomainEvent) =>
        event.type === "provider-turn.updated" && event.payload.status === "running";
      const send = (id: string) =>
        orchestrator.dispatch({
          type: "message.dispatch",
          origin: { kind: "user" },
          commandId: CommandId.make(id),
          threadId,
          messageId: MessageId.make(id),
          text: id,
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        });
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("create"),
        threadId,
        projectId: ProjectId.make("project:codex-stricter-access"),
        title: "Codex stricter access",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: cwd,
        createdBy: "user",
        creationSource: "web",
      });
      yield* until(turnRuns, send("first"));
      yield* until(
        (event) => event.type === "run.updated" && event.payload.status === "completed",
        codex.completeTurn(codex.turnIds[0]!),
      );
      yield* orchestrator.dispatch({
        type: "thread.runtime-mode.apply",
        commandId: CommandId.make("supervised"),
        threadId,
        runtimeMode: "approval-required",
      });
      archived = replyLost;
      const before = codex.requests.length;
      yield* until(turnRuns, send("second"));

      const sent = codex.requests
        .slice(before)
        .filter(({ method }) => /^(thread\/(archive|unarchive|resume)|turn\/start)$/.test(method));
      assert.deepEqual(
        sent.map(({ method }) => method),
        [
          ...(replyLost ? ["thread/archive", "thread/unarchive"] : []),
          "thread/archive",
          "thread/resume",
          "thread/unarchive",
          "thread/resume",
          "turn/start",
        ],
      );
      assert.equal(sent.at(-2)?.params.sandbox, "read-only");
      assert.deepEqual(sent.at(-1)?.params.sandboxPolicy, { type: "readOnly" });
      assert.equal(sent.at(-1)?.params.approvalPolicy, "untrusted");
    }).pipe(
      Effect.provide(
        ProviderReplayHarness.layerWithRegistry(
          { name: "codex-stricter-access" },
          ProviderAdapterRegistry.layerSingle(adapter),
        ),
      ),
    );
  }).pipe(
    Effect.scoped,
    Effect.provide(
      Layer.mergeAll(
        IdAllocator.layer,
        McpProviderSessions.layer,
        NodeServices.layer,
        NodeCrypto.layer,
      ),
    ),
  ),
);
