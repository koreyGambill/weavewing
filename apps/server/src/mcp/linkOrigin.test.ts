import * as ContextRecords from "../threadInsights/ContextRecords.ts";
import * as MonitoringDialogue from "../monitoring/MonitoringDialogue.ts";
import * as NotificationService from "../notifications/NotificationService.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  ContextTransferId,
  MessageId,
  EnvironmentId,
  NodeId,
  type OrchestrationV2Run,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { McpSchema, McpServer } from "effect/ai";

import * as ServerConfig from "../config.ts";
import { CodexProviderCapabilitiesV2 } from "../orchestration-v2/Adapters/CodexAdapterV2.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import type * as ProviderAdapter from "@weave/provider-core/server/ProviderAdapter";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import { makeSubagentChildThread } from "@weave/provider-core/server/subagentProjection";
import { isOutsideThread, StartedOutside } from "../orchestration-v2/StartedOutside.ts";
import * as ThreadForkService from "../orchestration-v2/ThreadForkService.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProviderReplayHarness from "../orchestration-v2/testkit/ProviderReplayHarness.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as DevelopmentEnvironmentLifecycle from "../developmentEnvironments/DevelopmentEnvironmentLifecycle.ts";
import * as DevelopmentEnvironments from "../developmentEnvironments/DevelopmentEnvironments.ts";
import * as ProjectCloneTracker from "../project/ProjectCloneTracker.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as CommandReceiptStore from "../orchestration-v2/CommandReceiptStore.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as RemoteDelegation from "../peer/RemoteDelegation.ts";
import * as SourceControlRepositoryService from "../sourceControl/SourceControlRepositoryService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as HtmlRender from "../htmlRender/HtmlRender.ts";
import * as McpHttpServer from "./McpHttpServer.ts";
import * as ThreadWorkspace from "../threadWorkspace/ThreadWorkspace.ts";
import * as ThreadMarks from "../threadWorkspace/ThreadMarks.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import * as PeerForwarding from "../peer/PeerForwarding.ts";
import * as ApprovalHistory from "../orchestration-v2/ApprovalHistory.ts";
import * as ThreadSearch from "../orchestration-v2/ThreadSearch.ts";
import * as PeerLinkRequests from "../peer/PeerLinkRequests.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";

// A linked environment's session drives this one's real orchestrator through
// its real Weave tools. What the link starts carries its origin, and the link
// changes only that.

const instanceId = ProviderInstanceId.make("codex");
const projectId = ProjectId.make("project:link-origin");
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No provider process needed for these commands"),
} as ProviderAdapter.ProviderAdapterV2["Service"];
const layerDatabase = SqlitePersistence.layerMemory;
const layerOrchestrator = Layer.mergeAll(
  layerDatabase,
  ProjectionStore.layer.pipe(Layer.provide(layerDatabase)),
  ProviderReplayHarness.layerWithRegistry(
    { name: "link-origin" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    { databaseLayer: layerDatabase, runEffectWorker: false },
  ),
);
const layerOrchestration = ThreadManagement.layer.pipe(
  Layer.provide(CommandReceiptStore.layer.pipe(Layer.provide(layerDatabase))),
  Layer.provideMerge(Layer.merge(layerOrchestrator, ServerSettings.layerTest())),
);

/** Launches dispatch the real thread.create, and nothing more: no workspace, no run. */
const layerLaunches = Layer.effect(
  ThreadLaunch.ThreadLaunchService,
  Effect.gen(function* () {
    const threads = yield* ThreadManagement.ThreadManagementService;
    return ThreadLaunch.ThreadLaunchService.of({
      launch: (input: ThreadLaunch.ThreadLaunchInput) =>
        threads
          .dispatch({
            type: "thread.create",
            commandId: input.commandId,
            threadId: input.threadId!,
            projectId: input.projectId,
            title: input.title,
            modelSelection: input.modelSelection,
            runtimeMode: input.runtimeMode,
            interactionMode: input.interactionMode,
            branch: null,
            worktreePath: null,
            ...(input.linkOrigin === undefined ? {} : { linkOrigin: input.linkOrigin }),
            ...(input.delegatedFrom === undefined ? {} : { delegatedFrom: input.delegatedFrom }),
            createdBy: input.createdBy,
            creationSource: input.creationSource,
          })
          .pipe(
            Effect.flatMap(() => threads.getThreadProjection(input.threadId!)),
            Effect.map((projection) => ({
              threadId: input.threadId!,
              projection,
              resumed: false,
            })),
            Effect.orDie,
          ),
    } as unknown as ThreadLaunch.ThreadLaunchService["Service"]);
  }),
);

const layerTools = Layer.mergeAll(
  McpHttpServer.layerOrchestratorToolkit.pipe(
    Layer.provide(Layer.merge(ThreadWorkspace.layerTest, ThreadMarks.layerTest)),
  ),
  McpHttpServer.layerThreadToolkit.pipe(
    Layer.provide(Layer.mock(HtmlRender.HtmlRender)({})),
    Layer.provide(Layer.mock(ContextRecords.ContextRecords)({})),
  ),
  McpHttpServer.layerProjectRegistration,
).pipe(
  Layer.provide(DocumentText.layer.pipe(Layer.provideMerge(NodeServices.layer))),
  Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
  Layer.provide(Layer.merge(layerLaunches, ThreadWorkspace.layerTest)),
  Layer.provide(NodeCrypto.layer),
  Layer.provide(
    Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
  ),
  Layer.provide(
    Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
      list: () => Effect.succeed([]),
    }),
  ),
  Layer.provide(Layer.mock(ScheduledTaskService.ScheduledTaskService)({})),
  Layer.provide(
    Layer.mock(ProjectService.ProjectService)({
      getById: (id) =>
        Effect.succeed(
          id === projectId
            ? Option.some({
                id,
                title: "weave",
                workspaceRoot: "/p/weave",
                defaultModelSelection: null,
                scripts: [],
                createdAt: "2026-10-18T00:00:00.000Z",
                updatedAt: "2026-10-18T00:00:00.000Z",
                deletedAt: null,
              })
            : Option.none(),
        ),
      create: (input) =>
        Effect.succeed({
          id: input.projectId,
          title: input.title,
          workspaceRoot: input.workspaceRoot,
          defaultModelSelection: null,
          scripts: [],
          createdAt: "2026-10-18T00:00:00.000Z",
          updatedAt: "2026-10-18T00:00:00.000Z",
          deletedAt: null,
        }),
      update: (input) =>
        Effect.succeed({
          id: input.projectId,
          title: input.title ?? "Untitled",
          workspaceRoot: "/p/weave",
          defaultModelSelection: null,
          scripts: [],
          createdAt: "2026-10-18T00:00:00.000Z",
          updatedAt: "2026-10-18T00:00:00.000Z",
          deletedAt: null,
        }),
    }),
  ),
  Layer.provide(Layer.mock(ProjectCloneTracker.ProjectCloneTracker)({})),
  Layer.provide(Layer.mock(SecretRequests.SecretRequests)({})),
  Layer.provide(Layer.mock(PeerForwarding.PeerForwarding)({})),
  Layer.provide(Layer.mock(PeerLinkRequests.PeerLinkRequests)({})),
  Layer.provide(Layer.mock(PeerLinks.PeerLinks)({})),
  Layer.provide(
    Layer.merge(
      Layer.mock(ThreadSearch.ThreadSearch)({}),
      Layer.mock(ApprovalHistory.ApprovalHistory)({}),
    ),
  ),
  Layer.provide(Layer.mock(RemoteDelegation.RemoteDelegation)({})),
  Layer.provide(
    Layer.mergeAll(
      Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({ namedProjectsRoot: "/p" }),
      Layer.mock(DevelopmentEnvironments.DevelopmentEnvironments)({}),
      Layer.mock(DevelopmentEnvironmentLifecycle.DevelopmentEnvironmentLifecycle)({}),
    ),
  ),
  Layer.provide(Layer.mock(GitVcsDriver.GitVcsDriver)({})),
  Layer.provide(
    Layer.mock(SourceControlRepositoryService.SourceControlRepositoryService)({
      cloneRepository: (input) =>
        Effect.succeed({
          cwd: input.destinationPath,
          remoteUrl: "https://github.com/pingdotgg/t3code.git",
          repository: null,
        }),
    }),
  ),
  Layer.provide(
    ServerConfig.layerTest(process.cwd(), { prefix: "weave-link-origin-" }).pipe(
      Layer.provide(NodeServices.layer),
    ),
  ),
  Layer.provide(
    Layer.mergeAll(
      NodeServices.layer,
      Layer.mock(MonitoringDialogue.MonitoringDialogue)({}),
      Layer.mock(NotificationService.NotificationService)({}),
    ),
  ),
);

const mcpClient = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "link-origin", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "link-origin", version: "1" },
  },
  getClient: Effect.die("unused"),
});

const clientScope = (
  sessionId: string,
  linked: boolean,
  access: McpInvocationContext.McpClientCaller["access"],
): McpInvocationContext.McpInvocationScope => ({
  environmentId: EnvironmentId.make("environment:box"),
  requestNamespace: `client:${sessionId}`,
  thread: undefined,
  client: { sessionId, label: `Weavewing · ${sessionId}`, access, linked },
  capabilities: new Set(["orchestration", "worktree", "pull-requests"]),
  issuedAt: 0,
});
const laptop = clientScope("laptop", true, "auto");
const desk = clientScope("desk", true, "auto");
const trusted = clientScope("trusted", true, "full-access");
const claudeCode = clientScope("claude-code", false, "full-access");

const call = (
  scope: McpInvocationContext.McpInvocationScope,
  name: string,
  args: Record<string, unknown>,
) =>
  McpServer.McpServer.pipe(
    Effect.flatMap((server) => server.callTool({ name, arguments: args })),
    Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
    Effect.provideService(McpSchema.McpServerClient, mcpClient),
  );

const failureCode = (result: McpSchema.CallToolResult) => {
  const text = result.content[0];
  return result.isError === true && text?.type === "text"
    ? (JSON.parse(text.text) as { code: string }).code
    : undefined;
};

const launch = (
  scope: McpInvocationContext.McpInvocationScope,
  title: string,
  extra: Record<string, unknown> = {},
) =>
  call(scope, "weave_thread_launch", {
    projectId,
    title,
    modelSelection: { instanceId, model: "gpt-5" },
    ...extra,
  }).pipe(
    Effect.map((result) => {
      assert.equal(result.isError, false, JSON.stringify(result.content));
      return (result.structuredContent as { threadId: ThreadId }).threadId;
    }),
  );

const usersOwnThread = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const threadId = ThreadId.make("thread:users-own");
  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make("create:users-own"),
    threadId,
    projectId,
    title: "The user's own",
    modelSelection: { instanceId, model: "gpt-5" },
    // Within an `auto` link's modes, so only the fence decides.
    runtimeMode: "auto",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
  return threadId;
});

it.layer(Layer.provideMerge(layerTools, layerOrchestration))("work a link starts", (it) => {
  it.effect("is stamped, and so is the work it derives", () =>
    Effect.gen(function* () {
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const launched = yield* launch(laptop, "Started from the laptop");
      const shell = yield* projections.getThreadShell(launched);
      assert.deepEqual(shell?.linkOrigin, {
        sessionId: "laptop",
        label: "Weavewing · laptop",
        access: "auto",
      });

      // A subagent of it and a fork of it are built from its thread, origin included.
      const thread = (yield* ThreadManagement.ThreadManagementService.pipe(
        Effect.flatMap((threads) => threads.getThreadProjection(launched)),
      )).thread;
      const child = makeSubagentChildThread({
        parentThread: thread,
        childThreadId: ThreadId.make("thread:child"),
        parentNodeId: NodeId.make("node:child"),
        activeProviderThreadId: null,
        providerInstanceId: instanceId,
        modelSelection: { instanceId, model: "gpt-5" },
        title: "Child",
        now: thread.createdAt,
        createdBy: "agent",
        creationSource: "mcp",
      });
      assert.deepEqual(child.linkOrigin, shell?.linkOrigin);
      const fork = yield* ThreadForkService.ThreadForkServiceV2.pipe(
        Effect.flatMap((forks) =>
          forks.plan({
            sourceProjection: { thread },
            sourceRun: { id: RunId.make("run:source"), status: "completed" } as OrchestrationV2Run,
            sourceProviderThread: undefined,
            canonicalSourcePoint: { threadId: launched },
            transferId: ContextTransferId.make("transfer:fork"),
            targetThreadId: ThreadId.make("thread:fork"),
            createdBy: "agent",
            creationSource: "mcp",
            createdAt: thread.createdAt,
          }),
        ),
        Effect.provide(ThreadForkService.layer),
      );
      assert.deepEqual(fork.targetThread.linkOrigin, shell?.linkOrigin);

      // An ordinary outside agent's launch is not a link's.
      const plain = yield* launch(claudeCode, "Started by Claude Code");
      assert.equal((yield* projections.getThreadShell(plain))?.linkOrigin, undefined);

      // A link's delegated task names its parent there; only a link's launch may.
      const delegatedFrom = {
        environmentId: "environment-laptop",
        threadId: "thread:laptop-parent",
        title: "Laptop parent",
      };
      const task = yield* launch(laptop, "Delegated from the laptop", { delegatedFrom });
      assert.deepEqual((yield* projections.getThreadShell(task))?.delegatedFrom, delegatedFrom);
      const claimed = yield* launch(claudeCode, "Claims a parent", { delegatedFrom });
      assert.equal((yield* projections.getThreadShell(claimed))?.delegatedFrom, undefined);

      // A link whose session records its environment names only parents there.
      const pairedAs = (id: string): McpInvocationContext.McpInvocationScope => ({
        ...laptop,
        client: { ...laptop.client!, peerEnvironmentId: EnvironmentId.make(id) },
      });
      const own = yield* launch(pairedAs("environment-laptop"), "Own parent", { delegatedFrom });
      assert.deepEqual((yield* projections.getThreadShell(own))?.delegatedFrom, delegatedFrom);
      const third = yield* launch(pairedAs("environment-studio"), "Third", { delegatedFrom });
      assert.equal((yield* projections.getThreadShell(third))?.delegatedFrom, undefined);
    }),
  );

  it.effect("marks what a sign-in from outside starts, and what that starts in turn", () =>
    Effect.gen(function* () {
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const marked = (threadId: ThreadId) =>
        projections
          .getThreadShell(threadId)
          .pipe(Effect.map((shell) => shell !== null && isOutsideThread(shell)));
      const create = (id: string) =>
        orchestrator
          .dispatch({
            type: "thread.create",
            commandId: CommandId.make(`create:${id}`),
            threadId: ThreadId.make(id),
            projectId,
            title: id,
            modelSelection: { instanceId, model: "gpt-5" },
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            createdBy: "agent",
            creationSource: "mcp",
            initialMessage: {
              messageId: MessageId.make(`message:${id}`),
              origin: { kind: "user" },
              text: "Start",
              attachments: [],
              workspaceStrategy: { type: "root" },
            },
          })
          .pipe(Effect.as(ThreadId.make(id)));
      const inThread = (threadId: ThreadId): McpInvocationContext.McpInvocationScope => ({
        ...claudeCode,
        thread: { threadId, providerSessionId: "session", providerInstanceId: instanceId },
        client: undefined,
      });

      const plain = yield* launch(claudeCode, "Started by a sign-in");
      assert.isTrue(yield* marked(plain));
      assert.isTrue(yield* marked(yield* launch(trusted, "Started by a full-access link")));
      const cli = {
        ...claudeCode,
        client: { ...claudeCode.client!, postingIdentity: "local-cli" },
      };
      const local = yield* launch(cli, "Started by this machine's command line");
      assert.isFalse(yield* marked(local));
      // An agent's shell names its thread, so the command line does not launder work from outside.
      const cliIn = (threadId: string) => ({
        ...claudeCode,
        client: {
          ...claudeCode.client!,
          postingIdentity: McpInvocationContext.localCliIdentity(threadId),
        },
      });
      assert.isTrue(yield* marked(yield* launch(cliIn(plain), "By a marked thread's command")));
      assert.isFalse(yield* marked(yield* launch(cliIn(local), "By a local thread's command")));
      assert.isFalse(yield* marked(yield* launch(cliIn("elsewhere"), "Another server's thread")));

      // A helper, a new thread or a task's run started by marked work is marked too.
      const context = McpInvocationContext.McpInvocationContext;
      assert.isTrue(
        yield* create("by-marked").pipe(
          Effect.provideService(context, inThread(plain)),
          Effect.flatMap(marked),
        ),
      );
      assert.isFalse(
        yield* create("by-local").pipe(
          Effect.provideService(context, inThread(local)),
          Effect.flatMap(marked),
        ),
      );
      assert.isTrue(
        yield* create("by-task").pipe(
          Effect.provideService(StartedOutside, true),
          Effect.flatMap(marked),
        ),
      );
      // The mark cannot be claimed away or claimed by a client's command.
      assert.isFalse(yield* marked(yield* create("by-user")));

      // Copies and helpers are built from the marked thread, whoever makes them.
      const { thread } =
        yield* (yield* ThreadManagement.ThreadManagementService).getThreadProjection(plain);
      const child = makeSubagentChildThread({
        parentThread: thread,
        childThreadId: ThreadId.make("thread:marked-child"),
        parentNodeId: NodeId.make("node:marked-child"),
        activeProviderThreadId: null,
        providerInstanceId: instanceId,
        modelSelection: { instanceId, model: "gpt-5" },
        title: "Child",
        now: thread.createdAt,
        createdBy: "agent",
        creationSource: "mcp",
      });
      assert.isTrue(child.startedOutside);
      const fork = yield* ThreadForkService.ThreadForkServiceV2.pipe(
        Effect.flatMap((forks) =>
          forks.plan({
            sourceProjection: { thread },
            sourceRun: { id: RunId.make("run:marked"), status: "completed" } as OrchestrationV2Run,
            sourceProviderThread: undefined,
            canonicalSourcePoint: { threadId: plain },
            transferId: ContextTransferId.make("transfer:marked-fork"),
            targetThreadId: ThreadId.make("thread:marked-fork"),
            createdBy: "user",
            creationSource: "web",
            createdAt: thread.createdAt,
          }),
        ),
        Effect.provide(ThreadForkService.layer),
      );
      assert.isTrue(fork.targetThread.startedOutside);

      // An agent can still be at work after its thread was deleted, and keeps the mark.
      yield* orchestrator.dispatch({
        type: "thread.delete",
        commandId: CommandId.make("delete-marked"),
        threadId: plain,
      });
      assert.isTrue(
        yield* create("by-deleted").pipe(
          Effect.provideService(context, inThread(plain)),
          Effect.flatMap(marked),
        ),
      );
      assert.isTrue(yield* marked(yield* launch(cliIn(plain), "By a deleted thread's command")));
    }),
  );

  it.effect("changes only that link's threads below full access", () =>
    Effect.gen(function* () {
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const users = yield* usersOwnThread;
      const ownLaunch = yield* launch(laptop, "The laptop's");
      const rename = (scope: McpInvocationContext.McpInvocationScope, threadId: ThreadId) =>
        call(scope, "weave_thread_update", {
          threadId,
          action: "rename",
          title: `Renamed by ${scope.client!.sessionId}`,
        });

      // The link may change what it started.
      assert.equal((yield* rename(laptop, ownLaunch)).isError, false);
      assert.equal((yield* projections.getThreadShell(ownLaunch))?.title, "Renamed by laptop");
      // Not the user's own thread, nor another link's.
      assert.equal(failureCode(yield* rename(laptop, users)), "capability_denied");
      assert.equal(failureCode(yield* rename(desk, ownLaunch)), "capability_denied");
      assert.equal((yield* projections.getThreadShell(users))?.title, "The user's own");
      // An ordinary outside agent is not fenced.
      assert.equal((yield* rename(claudeCode, users)).isError, false);
      // Naming this environment's own id is still this environment's thread.
      for (const [name, args] of [
        ["weave_thread_send", { message: "From the laptop." }],
        ["weave_thread_interrupt", {}],
      ] as const) {
        const result = yield* call(laptop, name, {
          ...args,
          environmentId: laptop.environmentId,
          threadId: users,
        });
        assert.equal(failureCode(result), "capability_denied", name);
      }

      // Nor scheduled tasks, which belong to no thread.
      assert.equal(
        failureCode(yield* call(laptop, "delete_scheduled_task", { scheduledTaskId: "any" })),
        "capability_denied",
      );

      // Reads are not fenced.
      const read = yield* call(laptop, "weave_thread_read", { threadId: users });
      assert.equal(read.isError, false);
    }),
  );

  it.effect("labels threads as an agent, which cannot take away what the user set", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = yield* usersOwnThread;
      const setByUser = (tag: string, tagged = true) =>
        orchestrator.dispatch({
          type: "thread.tag.set",
          commandId: CommandId.make(`user-tag:${tag}:${tagged}`),
          threadId,
          tag,
          tagged,
        });
      const label = (action: string, name: string, extra: Record<string, unknown> = {}) =>
        call(claudeCode, "weave_thread_update", { threadId, action, label: name, ...extra });
      const labels = Effect.map(
        call(claudeCode, "weave_thread_read", { threadId }),
        (result) =>
          (result.structuredContent as { thread: { labels?: ReadonlyArray<unknown> } }).thread
            .labels ?? [],
      );
      yield* setByUser("Needs review");

      // A new label takes a second word; one that differs only in spelling is the one in use.
      const unknown = yield* label("add_label", "bug");
      assert.equal(failureCode(unknown), "invalid_request");
      assert.include(JSON.stringify(unknown.content), "Needs review");
      assert.equal((yield* label("add_label", "bug", { newLabel: true })).isError, false);
      assert.equal((yield* label("add_label", "needs-review")).isError, false);
      assert.deepEqual(yield* labels, [
        { label: "Needs review", addedBy: "user" },
        { label: "bug", addedBy: "agent" },
      ]);

      // Asking again leaves the label the user's.
      assert.equal(
        failureCode(yield* label("remove_label", "Needs review")),
        "orchestration_error",
      );
      assert.equal((yield* label("remove_label", "bug")).isError, false);
      assert.deepEqual(yield* labels, [{ label: "Needs review", addedBy: "user" }]);

      // Once the user sets an agent's label, it is theirs.
      yield* label("add_label", "bug", { newLabel: true });
      yield* setByUser("bug");
      assert.equal(failureCode(yield* label("remove_label", "bug")), "orchestration_error");
    }),
  );

  it.effect("keeps one spelling of a label, the thread's own first", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const first = yield* launch(claudeCode, "First to triage");
      const second = yield* launch(claudeCode, "Second to triage");
      const add = (threadId: ThreadId, label: string) =>
        call(claudeCode, "weave_thread_update", {
          threadId,
          action: "add_label",
          label,
          newLabel: true,
        });
      const tagsOf = (threadId: ThreadId) =>
        Effect.map(projections.getThreadShell(threadId), (shell) => shell?.tags ?? []);

      // Two agents name the same new label at the same moment.
      yield* Effect.all([add(first, "Needs Triage"), add(second, "needs-triage")], {
        concurrency: "unbounded",
      });
      const spelling = yield* tagsOf(first);
      assert.lengthOf(spelling, 1);
      assert.deepEqual(yield* tagsOf(second), spelling);

      // The user spelled it their own way here, so the common spelling adds no second label.
      const third = yield* launch(claudeCode, "Third to triage");
      yield* orchestrator.dispatch({
        type: "thread.tag.set",
        commandId: CommandId.make("user-tag:own-spelling"),
        threadId: third,
        tag: "NEEDS_TRIAGE",
        tagged: true,
      });
      yield* add(third, spelling[0]!);
      assert.deepEqual(yield* tagsOf(third), ["NEEDS_TRIAGE"]);
    }),
  );

  it.effect("answers a repeated label request as accepted, also once the label is gone", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = yield* launch(claudeCode, "Labeled once");
      const other = yield* launch(claudeCode, "Labeled by the user");
      const setByUser = (target: ThreadId, tagged: boolean) =>
        orchestrator.dispatch({
          type: "thread.tag.set",
          commandId: CommandId.make(`user-tag:short-lived:${target}:${tagged}`),
          threadId: target,
          tag: "short-lived",
          tagged,
        });
      const add = call(claudeCode, "weave_thread_update", {
        threadId,
        action: "add_label",
        label: "short-lived",
        clientRequestId: "label-once",
      });
      yield* setByUser(other, true);
      const accepted = yield* add;
      assert.equal(accepted.isError, false, JSON.stringify(accepted.content));
      yield* setByUser(other, false);
      yield* setByUser(threadId, false);
      assert.deepEqual((yield* add).structuredContent, accepted.structuredContent);
    }),
  );

  it.effect("carries out a request id reused for another label", () =>
    Effect.gen(function* () {
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const threadId = yield* launch(claudeCode, "Labeled twice");
      const change = (action: string, label: string) =>
        call(claudeCode, "weave_thread_update", {
          threadId,
          action,
          label,
          ...(action === "add_label" ? { newLabel: true } : {}),
          clientRequestId: "same-id",
        });
      const tags = Effect.map(projections.getThreadShell(threadId), (shell) => shell?.tags ?? []);
      yield* change("add_label", "reused one");
      yield* change("add_label", "reused two");
      assert.deepEqual(yield* tags, ["reused one", "reused two"]);
      yield* change("remove_label", "reused one");
      yield* change("remove_label", "reused two");
      assert.deepEqual(yield* tags, []);
    }),
  );

  it.effect("is not fenced when the link has full access, but still says where it came from", () =>
    Effect.gen(function* () {
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const users = yield* usersOwnThread;
      const launched = yield* launch(trusted, "Started from the desk");
      assert.deepEqual((yield* projections.getThreadShell(launched))?.linkOrigin, {
        sessionId: "trusted",
        label: "Weavewing · trusted",
        access: "full-access",
      });

      const renamed = yield* call(trusted, "weave_thread_update", {
        threadId: users,
        action: "rename",
        title: "Renamed from the desk",
      });
      assert.equal(renamed.isError, false, JSON.stringify(renamed.content));
      for (const [name, args] of [
        ["weave_project_update", { projectId, title: "The desk's now" }],
        ["weave_project_create", { title: "weave", workspaceRoot: "/p/weave" }],
      ] as const) {
        const changed = yield* call(trusted, name, args);
        assert.equal(changed.isError, false, `${name}: ${JSON.stringify(changed.content)}`);
      }
    }),
  );
});
