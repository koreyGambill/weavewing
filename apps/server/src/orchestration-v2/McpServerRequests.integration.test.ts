import type { SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  agentEnabledMcpServerNotice,
  ClaudeSettings,
  CommandId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationV2DomainEvent,
} from "@weave/contracts";
import * as IdAllocator from "@weave/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@weave/provider-core/server/McpProviderSessions";
import { checkpointWorkspace } from "@weave/provider-testing/replayWorkspace";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ClaudeAdapterV2 from "./Adapters/ClaudeAdapterV2.ts";
import * as CommandReceiptStore from "./CommandReceiptStore.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as McpServerRequests from "./McpServerRequests.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";
import * as ThreadMcpServers from "./ThreadMcpServers.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";

const sessionId = "mcp-on-request-session";
const settings = Schema.decodeSync(ClaudeSettings)({});
const modelSelection = {
  instanceId: ProviderInstanceId.make("claudeAgent"),
  model: "claude-sonnet-4-6",
};
const threadId = ThreadId.make("thread:mcp-on-request");
const projectId = ProjectId.make("project:mcp-on-request");

const result = (uuid: string) =>
  ({
    type: "result",
    subtype: "success",
    uuid,
    session_id: sessionId,
    is_error: false,
    num_turns: 1,
    result: "",
    stop_reason: "end_turn",
    terminal_reason: "completed",
    permission_denials: [],
    duration_ms: 1,
    duration_api_ms: 1,
    total_cost_usd: 0,
    usage: { input_tokens: 1, output_tokens: 1 },
    modelUsage: {},
  }) as unknown as SDKMessage;

const baseLayer = Layer.mergeAll(
  IdAllocator.layer,
  McpProviderSessions.layer,
  NodeServices.layer,
  NodeCrypto.layer,
);

const runWithHarness = <E>(
  name: string,
  body: (harness: {
    readonly orchestrator: Orchestrator.OrchestratorV2["Service"];
    readonly worker: EffectWorker.OrchestrationEffectWorkerV2["Service"];
    readonly threads: ThreadManagementService.ThreadManagementService["Service"];
    readonly requests: McpServerRequests.McpServerRequests["Service"];
    readonly processes: ReadonlyArray<{
      readonly frames: Queue.Queue<SDKMessage>;
      readonly options: ClaudeAdapterV2.ClaudeAgentSdkQueryOptions;
    }>;
    readonly offers: ReadonlyArray<SDKUserMessage>;
    readonly watch: (
      predicate: (event: OrchestrationV2DomainEvent) => boolean,
    ) => Effect.Effect<Fiber.Fiber<void, Orchestrator.OrchestratorV2Error>, never, never>;
    readonly turnRunning: () => Effect.Effect<
      Fiber.Fiber<void, Orchestrator.OrchestratorV2Error>,
      never,
      never
    >;
    readonly startAskingTurn: Effect.Effect<
      void,
      | Orchestrator.OrchestratorV2Error
      | EffectWorker.OrchestrationEffectWorkerError
      | Effect.Error<
          ReturnType<
            ThreadManagementService.ThreadManagementService["Service"]["setThreadToolOverrides"]
          >
        >
    >;
  }) => Effect.Effect<void, E>,
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const cwd = yield* checkpointWorkspace(name);
    const configDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: `weave-${name}-` });
    const processes: Array<{
      readonly frames: Queue.Queue<SDKMessage>;
      readonly options: ClaudeAdapterV2.ClaudeAgentSdkQueryOptions;
    }> = [];
    const offers: Array<SDKUserMessage> = [];
    const adapter = yield* ClaudeAdapterV2.makeClaudeAdapterV2({
      instanceId: modelSelection.instanceId,
      settings,
      environment: { CLAUDE_CONFIG_DIR: configDir },
      attachmentsDir: cwd,
      fileSystem,
      path,
      random: yield* SecureRandom.SecureRandom,
      idAllocator: yield* IdAllocator.IdAllocatorV2,
      queryRunner: {
        allocateSessionId: Effect.succeed(sessionId),
        open: (input) =>
          Effect.gen(function* () {
            const frames = yield* Queue.unbounded<SDKMessage>();
            processes.push({ frames, options: input.options });
            return {
              messages: Stream.fromQueue(frames),
              offer: (message) => Effect.sync(() => void offers.push(message)),
              setModel: () => Effect.void,
              applyFlagSettings: () => Effect.void,
              setPermissionMode: () => Effect.void,
              renameSession: () => Effect.void,
              backgroundTasks: () => Effect.succeed(false),
              mcpServerStatus: Effect.succeed([]),
              readMcpResource: () => Effect.die("unexpected MCP resource read"),
              callMcpTool: () => Effect.die("unexpected MCP tool call"),
              listPermissionRules: Effect.succeed([]),
              stopTask: () => Effect.void,
              interrupt: Effect.void,
              close: Queue.shutdown(frames),
            };
          }),
        forkSession: () => Effect.die("unused"),
        subagentLaunchToolUseId: () => Effect.succeed(null),
        subagentModel: () => Effect.succeed(null),
        assertComplete: Effect.void,
      },
    });
    yield* Effect.gen(function* () {
      const scope = yield* Effect.scope;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const threadsLayer = ThreadManagementService.layer.pipe(
        Layer.provide(ServerSettings.layerTest()),
        Layer.provide(CommandReceiptStore.layer.pipe(Layer.provide(SqlitePersistence.layerMemory))),
      );
      // Built in the test's scope: the service forks its after-turn work into its layer's scope.
      const services = yield* Layer.build(
        McpServerRequests.layer.pipe(
          Layer.provideMerge(threadsLayer),
          Layer.provide(ServerSettings.layerTest()),
          // Nothing is live, so a name off the on-request list is unknown.
          Layer.provide(
            Layer.mock(ThreadMcpServers.ThreadMcpServers)({
              list: () => Effect.succeed({ servers: [] }),
            }),
          ),
        ),
      );
      const threads = Context.get(services, ThreadManagementService.ThreadManagementService);
      const requests = Context.get(services, McpServerRequests.McpServerRequests);
      const watch = (predicate: (event: OrchestrationV2DomainEvent) => boolean) =>
        orchestrator.streamDomainEvents.pipe(
          Stream.filter(predicate),
          Stream.take(1),
          Stream.runDrain,
          Effect.forkIn(scope),
        );
      const turnRunning = () =>
        watch(
          (event) => event.type === "provider-turn.updated" && event.payload.status === "running",
        );
      const startAskingTurn = Effect.gen(function* () {
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make("create"),
          threadId,
          projectId,
          title: "On request",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: cwd,
          createdBy: "user",
          creationSource: "web",
        });
        yield* threads.setThreadToolOverrides({
          threadId,
          toolOverrides: {
            enabledBuiltinTools: [],
            claudeAiConnectors: "default",
            omittedMcpServers: ["sentry"],
            onRequestMcpServers: ["datadog", "linear"],
          },
        });
        const firstRunning = yield* turnRunning();
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          origin: { kind: "user" },
          commandId: CommandId.make("first"),
          threadId,
          messageId: MessageId.make("first"),
          text: "Which Datadog monitor fired first?",
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        });
        yield* worker.drain();
        yield* Fiber.join(firstRunning);
      });
      yield* body({
        orchestrator,
        worker,
        threads,
        requests,
        processes,
        offers,
        watch,
        turnRunning,
        startAskingTurn,
      });
    }).pipe(
      Effect.provide(
        ProviderReplayHarness.layerWithRegistry(
          { name },
          ProviderAdapterRegistry.layerSingle(adapter),
          { runEffectWorker: false },
        ),
      ),
    );
  }).pipe(Effect.provide(baseLayer));

it.effect(
  "enables an on-request server when the asking turn ends, then resumes the agent with it loaded",
  () =>
    runWithHarness(
      "mcp-on-request",
      ({
        orchestrator,
        worker,
        requests,
        processes,
        offers,
        watch,
        turnRunning,
        startAskingTurn,
      }) =>
        Effect.gen(function* () {
          yield* startAskingTurn;

          // The first session leaves both servers out.
          assert.includeMembers(
            [...(processes[0]!.options.disallowedTools ?? [])],
            ["mcp__datadog", "mcp__linear"],
          );

          const refused = (server: string) =>
            requests.enable({ threadId, server }).pipe(
              Effect.flip,
              Effect.map((error) => error.reason),
            );
          assert.equal(yield* requests.enable({ threadId, server: "datadog" }), "enabling");
          assert.equal(
            yield* requests.enable({ threadId, server: "datadog" }),
            "already_requested",
          );
          // Only the user turns a switched-off server on, and unknown names are refused.
          assert.equal(yield* refused("sentry"), "off");
          assert.equal(yield* refused("github"), "not_on_request");
          // Nothing changes while the asking turn runs.
          assert.lengthOf(processes, 1);

          const resumed = yield* watch(
            (event) => event.type === "message.updated" && event.payload.origin?.kind === "system",
          );
          const run = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
          const runEnded = yield* watch(
            (event) =>
              event.type === "run.updated" &&
              event.payload.id === run.id &&
              event.payload.status === "completed",
          );
          yield* Queue.offer(processes[0]!.frames, result("first-done"));
          yield* Fiber.join(runEnded);
          // Taking the checkpoint finishes the turn, which lets the change apply.
          yield* worker.drain();
          yield* Fiber.join(resumed);
          const secondRunning = yield* turnRunning();
          yield* worker.drain();
          yield* orchestrator.resumeQueuedRuns;
          yield* worker.drain();
          yield* Fiber.join(secondRunning);

          const projection = yield* orchestrator.getThreadProjection(threadId);
          assert.deepEqual(projection.thread.toolOverrides?.onRequestMcpServers, ["linear"]);
          assert.isTrue(
            projection.turnItems.some(
              (item) =>
                item.type === "system_notice" &&
                item.message === agentEnabledMcpServerNotice("datadog"),
            ),
          );
          // The session restarted with datadog and resumed the agent in a new turn.
          assert.lengthOf(processes, 2);
          assert.notInclude([...(processes[1]!.options.disallowedTools ?? [])], "mcp__datadog");
          assert.include([...(processes[1]!.options.disallowedTools ?? [])], "mcp__linear");
          assert.include(
            JSON.stringify(offers.at(-1)?.message.content ?? ""),
            McpServerRequests.mcpServerEnabledText("datadog"),
          );
        }),
    ),
);

it.effect("batches multiple servers requested in one turn into a single restart and resume", () =>
  runWithHarness(
    "mcp-on-request-batch",
    ({ orchestrator, worker, requests, processes, watch, turnRunning, startAskingTurn }) =>
      Effect.gen(function* () {
        yield* startAskingTurn;

        assert.equal(yield* requests.enable({ threadId, server: "datadog" }), "enabling");
        assert.equal(yield* requests.enable({ threadId, server: "linear" }), "enabling");
        assert.equal(yield* requests.enable({ threadId, server: "linear" }), "already_requested");

        const resumed = yield* watch(
          (event) => event.type === "message.updated" && event.payload.origin?.kind === "system",
        );
        const run = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
        const runEnded = yield* watch(
          (event) =>
            event.type === "run.updated" &&
            event.payload.id === run.id &&
            event.payload.status === "completed",
        );
        yield* Queue.offer(processes[0]!.frames, result("batch-done"));
        yield* Fiber.join(runEnded);
        yield* worker.drain();
        yield* Fiber.join(resumed);
        const secondRunning = yield* turnRunning();
        yield* worker.drain();
        yield* orchestrator.resumeQueuedRuns;
        yield* worker.drain();
        yield* Fiber.join(secondRunning);

        const projection = yield* orchestrator.getThreadProjection(threadId);
        assert.deepEqual(projection.thread.toolOverrides?.onRequestMcpServers, []);
        assert.lengthOf(processes, 2);
        assert.lengthOf(
          projection.messages.filter((message) => message.origin?.kind === "system"),
          1,
        );
        assert.notInclude([...(processes[1]!.options.disallowedTools ?? [])], "mcp__datadog");
        assert.notInclude([...(processes[1]!.options.disallowedTools ?? [])], "mcp__linear");
      }),
  ),
);

it.effect("lapses a pending request when the user queues a new message before it applies", () =>
  runWithHarness(
    "mcp-on-request-superseded",
    ({ orchestrator, worker, requests, processes, watch, turnRunning, startAskingTurn }) =>
      Effect.gen(function* () {
        yield* startAskingTurn;

        assert.equal(yield* requests.enable({ threadId, server: "datadog" }), "enabling");
        // User queues a new message while the asking turn is still running.
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          origin: { kind: "user" },
          commandId: CommandId.make("second-user"),
          threadId,
          messageId: MessageId.make("second-user"),
          text: "Never mind Datadog, check the README instead.",
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
          createdBy: "user",
          creationSource: "web",
        });

        const firstRun = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
        const firstEnded = yield* watch(
          (event) =>
            event.type === "run.updated" &&
            event.payload.id === firstRun.id &&
            event.payload.status === "completed",
        );
        yield* Queue.offer(processes[0]!.frames, result("first-done"));
        yield* Fiber.join(firstEnded);
        const secondRunning = yield* turnRunning();
        yield* worker.drain();
        yield* orchestrator.resumeQueuedRuns;
        yield* worker.drain();
        yield* Fiber.join(secondRunning);

        const secondRun = (yield* orchestrator.getThreadProjection(threadId)).runs[1]!;
        const secondEnded = yield* watch(
          (event) =>
            event.type === "run.updated" &&
            event.payload.id === secondRun.id &&
            event.payload.status === "completed",
        );
        yield* Queue.offer(processes[0]!.frames, result("second-done"));
        yield* Fiber.join(secondEnded);
        yield* worker.drain();

        const projection = yield* orchestrator.getThreadProjection(threadId);
        // Datadog stayed on request, no session restart happened, and no system continuation ran.
        assert.deepEqual(projection.thread.toolOverrides?.onRequestMcpServers, [
          "datadog",
          "linear",
        ]);
        assert.lengthOf(processes, 1);
        assert.lengthOf(
          projection.messages.filter((message) => message.origin?.kind === "system"),
          0,
        );
      }),
  ),
);

it.effect("tells the agent and keeps the live session when background work blocks a restart", () =>
  runWithHarness(
    "mcp-on-request-background",
    ({ orchestrator, worker, requests, processes, offers, watch, turnRunning, startAskingTurn }) =>
      Effect.gen(function* () {
        yield* startAskingTurn;

        const backgroundRecorded = yield* watch(
          (event) =>
            event.type === "provider-thread.updated" &&
            (event.payload.pendingBackgroundTasks?.length ?? 0) > 0,
        );
        yield* Queue.offer(processes[0]!.frames, {
          type: "system",
          subtype: "task_started",
          task_id: "bg-1",
          tool_use_id: "tool-bg-1",
          description: "Background build",
          is_backgrounded: true,
          task_type: "local_bash",
          uuid: "started-bg-1",
          session_id: sessionId,
        } as unknown as SDKMessage);
        yield* Fiber.join(backgroundRecorded);

        assert.equal(yield* requests.enable({ threadId, server: "datadog" }), "enabling");
        const resumed = yield* watch(
          (event) => event.type === "message.updated" && event.payload.origin?.kind === "system",
        );
        const run = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
        const runEnded = yield* watch(
          (event) =>
            event.type === "run.updated" &&
            event.payload.id === run.id &&
            event.payload.status === "completed",
        );
        yield* Queue.offer(processes[0]!.frames, result("bg-done"));
        yield* Fiber.join(runEnded);
        yield* worker.drain();
        yield* Fiber.join(resumed);
        const secondRunning = yield* turnRunning();
        yield* worker.drain();
        yield* orchestrator.resumeQueuedRuns;
        yield* worker.drain();
        yield* Fiber.join(secondRunning);

        const projection = yield* orchestrator.getThreadProjection(threadId);
        // The live process was not restarted and datadog stayed on request, with the reason told.
        assert.lengthOf(processes, 1);
        assert.deepEqual(projection.thread.toolOverrides?.onRequestMcpServers, [
          "datadog",
          "linear",
        ]);
        assert.include(
          JSON.stringify(offers.at(-1)?.message.content ?? ""),
          "a restart now would end background agents or commands this thread is running.",
        );
      }),
  ),
);
