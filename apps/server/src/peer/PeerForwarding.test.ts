import * as ContextRecords from "../threadInsights/ContextRecords.ts";
import * as MonitoringDialogue from "../monitoring/MonitoringDialogue.ts";
import * as NotificationService from "../notifications/NotificationService.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import { NodeHttpServer } from "@effect/platform-node";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  CommandId,
  MessageId,
  EnvironmentId,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadShell,
  type SourceControlCloneRepositoryInput,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@weave/contracts";
import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";
import * as Deferred from "effect/Deferred";
import * as Scope from "effect/Scope";
import * as Exit from "effect/Exit";
import * as DateTime from "effect/DateTime";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import { CodexProviderCapabilitiesV2 } from "../orchestration-v2/Adapters/CodexAdapterV2.ts";
import * as ProviderReplayHarness from "../orchestration-v2/testkit/ProviderReplayHarness.ts";
import { McpSchema, McpServer } from "effect/ai";

import * as ServerConfig from "../config.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ApprovalHistory from "../orchestration-v2/ApprovalHistory.ts";
import * as ThreadSearch from "../orchestration-v2/ThreadSearch.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as DevelopmentEnvironmentLifecycle from "../developmentEnvironments/DevelopmentEnvironmentLifecycle.ts";
import * as DevelopmentEnvironments from "../developmentEnvironments/DevelopmentEnvironments.ts";
import * as SourceControlRepositoryService from "../sourceControl/SourceControlRepositoryService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ProjectCloneTracker from "../project/ProjectCloneTracker.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as RemoteDelegation from "./RemoteDelegation.ts";
import * as HtmlRender from "../htmlRender/HtmlRender.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as ThreadWorkspace from "../threadWorkspace/ThreadWorkspace.ts";
import * as ThreadMarks from "../threadWorkspace/ThreadMarks.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import * as EffectOutbox from "../orchestration-v2/EffectOutbox.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ThreadReplies from "../orchestration-v2/ThreadReplies.ts";
import * as PeerMcpClient from "./PeerMcpClient.ts";
import * as PeerForwarding from "./PeerForwarding.ts";
import * as PeerLinks from "./PeerLinks.ts";
import * as PeerLinkRequests from "./PeerLinkRequests.ts";
import { unattributed } from "../profiles/wordsOf.testkit.ts";
import { descriptorOf, layerLinkingEnvironment, linkTo, servePeer } from "./PeerLinks.testkit.ts";

const laptop = descriptorOf("environment-laptop", "Laptop");
const box = descriptorOf("environment-box", "Box");
const boxProject = ProjectId.make("project:box");
const boxThread = ThreadId.make("thread:box-auto");
const boxRun = RunId.make("run:box-auto");
/** The laptop thread `boxThread` delegated a task to. */
const boxTask = ThreadId.make("thread:laptop-child-of-box");

/** What B's thread service was asked to do. */
interface Seen {
  readonly sends: ReadonlyArray<ThreadManagement.ThreadManagementSendInput>;
  readonly waits: ReadonlyArray<ThreadManagement.ThreadManagementWaitInput>;
  readonly launches: ReadonlyArray<ThreadLaunch.ThreadLaunchInput>;
  readonly projects: ReadonlyArray<ProjectService.ProjectCreateInput>;
  readonly clones: ReadonlyArray<SourceControlCloneRepositoryInput>;
  /** Commands dispatched and delegated-task stops, as `<type> <threadId>`. */
  readonly stops: ReadonlyArray<string>;
}
const nothingSeen: Seen = {
  sends: [],
  waits: [],
  launches: [],
  projects: [],
  clones: [],
  stops: [],
};

/** The box user's own thread, which no link started. */
const usersThread = ThreadId.make("thread:box-users-own");

/**
 * B's threads: one `auto` thread in `boxProject` that the laptop's link
 * started, whose run finishes on the third wait, and the box user's own.
 * Every send and wait is recorded.
 */
const boxThreads = (seen: Ref.Ref<Seen>, linkSession: Ref.Ref<string>) => {
  const base = { ...liveThreadShell(boxThread, { runtimeMode: "auto" }), projectId: boxProject };
  const linked = Ref.get(linkSession).pipe(
    Effect.map((sessionId) => ({
      ...base,
      linkOrigin: { sessionId, label: "Weavewing · Laptop" },
    })),
  );
  const users = { ...liveThreadShell(usersThread, { runtimeMode: "auto" }), projectId: boxProject };
  const run = (status: OrchestrationV2Run["status"]) =>
    ({
      id: boxRun,
      status,
      ordinal: 1,
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "test" },
      requestedAt: DateTime.makeUnsafe(0),
      startedAt: null,
      completedAt: null,
    }) as unknown as OrchestrationV2Run;
  const shellOf = (threadId: ThreadId): Effect.Effect<OrchestrationV2ThreadShell | null> =>
    threadId === boxThread ? linked : Effect.succeed(threadId === usersThread ? users : null);
  const projectionOf = (threadId: ThreadId) =>
    shellOf(threadId).pipe(
      Effect.map(
        (thread) =>
          ({
            thread,
            runs: [run("completed")],
            providerTurns: [],
            runtimeRequests: [],
            messages: [],
            turnItems: [],
            // The box's own record of the one task its thread delegated to the laptop.
            subagents:
              threadId === boxThread
                ? [{ remoteChild: { environmentId: laptop.environmentId, threadId: boxTask } }]
                : [],
          }) as never,
      ),
    );
  return Layer.mock(ThreadManagement.ThreadManagementService)({
    getThreadShell: shellOf,
    getTimelinePage: () =>
      Effect.succeed({ items: [], totalItems: 0, hasMore: false, hasEarlier: false }),
    getProjectThreadRecords: (input) => projectionOf(input.threadId),
    getThreadRecords: (threadId) => projectionOf(threadId),
    listProjectThreads: () => linked.pipe(Effect.map((shell) => [shell] as never)),
    getShellSnapshot: () => linked.pipe(Effect.map((shell) => ({ threads: [shell] }) as never)),
    sendToThread: (input) =>
      Ref.update(seen, (current) => ({ ...current, sends: [...current.sends, input] })).pipe(
        Effect.as({ run: run("running"), delivery: "started" } as never),
      ),
    dispatch: (command) =>
      Ref.update(seen, (current) => ({
        ...current,
        stops: [
          ...current.stops,
          `${command.type} ${"threadId" in command ? command.threadId : ""}`,
        ],
      })).pipe(
        // The stop asks the provider to interrupt the thread's running turn.
        Effect.as({
          sequence: 0,
          storedEvents: [
            {
              sequence: 1,
              commandId: command.commandId,
              event: {
                type: "turn-item.updated",
                runId: boxRun,
                payload: {
                  type: "run_interrupt_request",
                  providerTurnId: "provider-turn:box-auto",
                },
              },
            },
          ],
        } as never),
      ),
    stopDelegatedTasks: (input) =>
      Ref.update(seen, (current) => ({
        ...current,
        stops: [...current.stops, `delegated-tasks.stop ${input.threadId}`],
      })),
    waitForThread: (input) =>
      Ref.update(seen, (current) => ({ ...current, waits: [...current.waits, input] })).pipe(
        Effect.as({ threadId: input.threadId, run: run("completed"), timedOut: false }),
      ),
  });
};

/** B launches whatever it is asked to, and records it. */
const boxLaunches = (seen: Ref.Ref<Seen>) =>
  Layer.mock(ThreadLaunch.ThreadLaunchService)({
    launch: (input) =>
      Ref.update(seen, (current) => ({ ...current, launches: [...current.launches, input] })).pipe(
        Effect.as({
          threadId: input.threadId,
          projection: {
            thread: {
              id: input.threadId,
              projectId: input.projectId,
              modelSelection: input.modelSelection,
              title: input.title,
            },
            runs: [],
          },
          resumed: false,
        } as unknown as ThreadLaunch.ThreadLaunchResult),
      ),
  });

/** B clones and registers whatever it is asked to, and records it. */
const boxProjects = (seen: Ref.Ref<Seen>) =>
  Layer.merge(
    Layer.mock(ProjectService.ProjectService)({
      getById: (id) =>
        Effect.succeed(
          id === boxProject
            ? Option.some({
                id,
                title: "weave",
                workspaceRoot: "/box/weave",
                defaultModelSelection: null,
                scripts: [],
                createdAt: "2026-10-18T00:00:00.000Z",
                updatedAt: "2026-10-18T00:00:00.000Z",
                deletedAt: null,
              })
            : Option.none(),
        ),
      create: (input) =>
        Ref.update(seen, (current) => ({
          ...current,
          projects: [...current.projects, input],
        })).pipe(
          Effect.as({
            id: input.projectId,
            title: input.title,
            workspaceRoot: input.workspaceRoot,
            defaultModelSelection: null,
            scripts: [],
            createdAt: "2026-10-18T00:00:00.000Z",
            updatedAt: "2026-10-18T00:00:00.000Z",
            deletedAt: null,
          }),
        ),
    }),
    Layer.mock(SourceControlRepositoryService.SourceControlRepositoryService)({
      cloneRepository: (input) =>
        Ref.update(seen, (current) => ({ ...current, clones: [...current.clones, input] })).pipe(
          Effect.as({
            cwd: input.destinationPath,
            remoteUrl: "https://github.com/pingdotgg/t3code.git",
            repository: null,
          }),
        ),
    }),
  );

/**
 * The orchestrator and project toolkits on B's real `/mcp`, behind its real
 * OAuth. `linkSession` is filled in once A links, so B's fixture thread reads
 * as one that link started.
 */
const serveBox = (seen: Ref.Ref<Seen>, linkSession: Ref.Ref<string>) =>
  servePeer(
    box,
    Layer.mergeAll(
      McpHttpServer.layerOrchestratorToolkit.pipe(
        Layer.provide(Layer.merge(ThreadWorkspace.layerTest, ThreadMarks.layerTest)),
      ),
      McpHttpServer.layerProjectRegistration,
      McpHttpServer.layerThreadToolkit.pipe(
        Layer.provide(Layer.mock(HtmlRender.HtmlRender)({})),
        Layer.provide(Layer.mock(ContextRecords.ContextRecords)({})),
      ),
    ).pipe(
      Layer.provide(DocumentText.layer.pipe(Layer.provideMerge(NodeServices.layer))),
      Layer.provide(NodeCrypto.layer),
      Layer.provide(boxThreads(seen, linkSession)),
      Layer.provide(
        Layer.merge(
          Layer.mock(ThreadSearch.ThreadSearch)({}),
          Layer.mock(ApprovalHistory.ApprovalHistory)({}),
        ),
      ),
      Layer.provide(Layer.merge(boxLaunches(seen), ThreadWorkspace.layerTest)),
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
            namedProjectsRoot: "/projects",
          }),
          Layer.mock(DevelopmentEnvironments.DevelopmentEnvironments)({}),
          Layer.mock(DevelopmentEnvironmentLifecycle.DevelopmentEnvironmentLifecycle)({}),
        ),
      ),
      Layer.provide(Layer.mock(GitVcsDriver.GitVcsDriver)({})),
      Layer.provide(boxProjects(seen)),
      Layer.provide(
        ServerConfig.layerTest(process.cwd(), { prefix: "weave-peer-forwarding-box-" }).pipe(
          Layer.provide(NodeServices.layer),
        ),
      ),
      Layer.provide(NodeServices.layer),
      Layer.provide(
        Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
      ),
      Layer.provide(Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({})),
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
          Layer.mock(MonitoringDialogue.MonitoringDialogue)({}),
          Layer.mock(NotificationService.NotificationService)({}),
        ),
      ),
      Layer.provide(Layer.mock(ProjectCloneTracker.ProjectCloneTracker)({})),
      Layer.provide(Layer.mock(SecretRequests.SecretRequests)({})),
      Layer.provide(ServerSettings.layerTest()),
      Layer.provide(Layer.mock(PeerForwarding.PeerForwarding)({})),
      Layer.provide(Layer.mock(RemoteDelegation.RemoteDelegation)({})),
      Layer.provide(Layer.mock(PeerLinkRequests.PeerLinkRequests)({})),
      Layer.provide(Layer.mock(PeerLinks.PeerLinks)({})),
    ),
  );

const mcpClient = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "peer-forwarding-test", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "peer-forwarding-test", version: "1" },
  },
  getClient: Effect.die("unused"),
});

/**
 * Environment A: its own orchestrator toolkit with forwarding, and a thread
 * caller whose modes the test picks, optionally backed by a real origin orchestrator.
 */
const makeLaptop = Effect.fn(function* (
  origin?: Orchestrator.OrchestratorV2["Service"],
  afterDispatch: Effect.Effect<void> = Effect.void,
  threadsHere: Partial<ThreadManagement.ThreadManagementService["Service"]> = {},
) {
  const baseLinking = yield* layerLinkingEnvironment(laptop).pipe(Layer.build);
  const peer = Context.get(baseLinking, PeerMcpClient.PeerMcpClient);
  const peerCalls = yield* Ref.make<
    ReadonlyArray<{ tool: string; arguments: Record<string, unknown> }>
  >([]);
  const linking = Context.add(baseLinking, PeerMcpClient.PeerMcpClient, {
    call: (input) =>
      Ref.update(peerCalls, (calls) => [...calls, input]).pipe(Effect.andThen(peer.call(input))),
  });
  const layerHere = Layer.mergeAll(
    McpHttpServer.layerOrchestratorToolkit.pipe(
      Layer.provide(Layer.merge(ThreadWorkspace.layerTest, ThreadMarks.layerTest)),
    ),
    McpHttpServer.layerProjectRegistration,
    McpHttpServer.layerThreadToolkit.pipe(
      Layer.provide(Layer.mock(HtmlRender.HtmlRender)({})),
      Layer.provide(Layer.mock(ContextRecords.ContextRecords)({})),
    ),
  ).pipe(
    Layer.provide(DocumentText.layer.pipe(Layer.provideMerge(NodeServices.layer))),
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provide(
      Layer.merge(
        Layer.mock(ThreadSearch.ThreadSearch)({}),
        Layer.mock(ApprovalHistory.ApprovalHistory)({}),
      ),
    ),
    Layer.provide(Layer.mock(ThreadLaunch.ThreadLaunchService)({})),
    Layer.provide(ThreadWorkspace.layerTest),
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
          namedProjectsRoot: "/projects",
        }),
        Layer.mock(DevelopmentEnvironments.DevelopmentEnvironments)({}),
        Layer.mock(DevelopmentEnvironmentLifecycle.DevelopmentEnvironmentLifecycle)({}),
      ),
    ),
    Layer.provide(Layer.mock(GitVcsDriver.GitVcsDriver)({})),
    Layer.provide(Layer.mock(SourceControlRepositoryService.SourceControlRepositoryService)({})),
    Layer.provide(
      ServerConfig.layerTest(process.cwd(), { prefix: "weave-peer-forwarding-laptop-" }).pipe(
        Layer.provide(NodeServices.layer),
      ),
    ),
    Layer.provide(NodeServices.layer),
    Layer.provideMerge(
      PeerForwarding.layer.pipe(
        Layer.provideMerge(
          ThreadReplies.layer.pipe(
            Layer.provide(EffectOutbox.layer),
            Layer.provide(Layer.mock(EventSink.EventSinkV2)({})),
          ),
        ),
      ),
    ),
    Layer.provide(Layer.succeedContext(linking)),
    Layer.provide(NodeCrypto.layer),
    Layer.provideMerge(
      Layer.mock(ThreadManagement.ThreadManagementService)({
        ...(origin === undefined
          ? {}
          : {
              dispatch: (command) => origin.dispatch(command).pipe(Effect.tap(() => afterDispatch)),
              getThreadRecords: origin.getThreadRecords,
            }),
        getThreadShell: (threadId) =>
          Effect.succeed(
            threadId === ThreadId.make("thread:laptop-from-desk")
              ? {
                  ...liveThreadShell(threadId, { runtimeMode: "full-access" }),
                  // Work another environment's link started on this laptop.
                  linkOrigin: { sessionId: "session:desk", label: "Weavewing · Desk" },
                }
              : threadId === ThreadId.make("thread:laptop-subagent")
                ? {
                    ...liveThreadShell(threadId, { runtimeMode: "full-access" }),
                    lineage: {
                      parentThreadId: ThreadId.make("thread:laptop-lead"),
                      relationshipToParent: "subagent",
                      rootThreadId: ThreadId.make("thread:laptop-lead"),
                    },
                  }
                : threadId === boxTask
                  ? {
                      ...liveThreadShell(threadId, { runtimeMode: "full-access" }),
                      delegatedFrom: {
                        environmentId: box.environmentId,
                        threadId: boxThread,
                        title: "Box",
                      },
                    }
                  : liveThreadShell(
                      threadId,
                      threadId === ThreadId.make("thread:laptop-plan")
                        ? { runtimeMode: "full-access", interactionMode: "plan" }
                        : { runtimeMode: "full-access" },
                    ),
          ),
        getProjectThreadRecords: ({ threadId }) =>
          Effect.succeed({
            thread: liveThreadShell(threadId, { runtimeMode: "full-access" }),
          } as never),
        hasReceipt: () => Effect.succeed(false),
        getThreadEventSequence: () => Effect.succeed(0),
        ...threadsHere,
      }),
    ),
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ProviderRegistry.ProviderRegistry)({}),
        Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({}),
        Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
        Layer.mock(MonitoringDialogue.MonitoringDialogue)({}),
        Layer.mock(NotificationService.NotificationService)({}),
        Layer.mock(ProjectService.ProjectService)({}),
        Layer.mock(ProjectCloneTracker.ProjectCloneTracker)({}),
        Layer.mock(SecretRequests.SecretRequests)({}),
        ServerSettings.layerTest(),
        // No thread here delegated to the box, so a send there is no follow-up.
        Layer.mock(RemoteDelegation.RemoteDelegation)({
          followUp: (_scope, _environmentId, _request, sent) => Effect.succeed(sent),
        }),
        Layer.mock(PeerLinkRequests.PeerLinkRequests)({}),
      ),
    ),
    Layer.fresh,
  );
  const serving = yield* Scope.make();
  yield* Effect.addFinalizer(() => Scope.close(serving, Exit.void));
  const here = yield* Layer.buildWithScope(layerHere, serving);
  const server = Context.get(here, McpServer.McpServer);
  const scopeOf = (
    caller: string,
    capabilities: ReadonlySet<McpInvocationContext.McpCapability> = new Set(["orchestration"]),
  ): McpInvocationContext.McpInvocationScope => ({
    environmentId: laptop.environmentId,
    requestNamespace: `provider-session:${caller}`,
    thread: {
      threadId: ThreadId.make(caller),
      providerSessionId: `provider-session:${caller}`,
      providerInstanceId: ProviderInstanceId.make("codex"),
    },
    client: undefined,
    capabilities,
    issuedAt: 1,
  });
  const call = (
    caller: string,
    name: string,
    args: Record<string, unknown>,
    capabilities?: ReadonlySet<McpInvocationContext.McpCapability>,
  ) =>
    server
      .callTool({ name, arguments: args })
      .pipe(
        Effect.provideService(
          McpInvocationContext.McpInvocationContext,
          scopeOf(caller, capabilities),
        ),
        Effect.provideService(McpSchema.McpServerClient, mcpClient),
      );
  /** Calls as a program outside Weavewing, signed in to this laptop's `/mcp`. */
  const callFromOutside = (name: string, args: Record<string, unknown>) =>
    server.callTool({ name, arguments: args }).pipe(
      Effect.provideService(McpInvocationContext.McpInvocationContext, {
        environmentId: laptop.environmentId,
        requestNamespace: "client:outside",
        thread: undefined,
        client: { sessionId: "outside", label: "Outside program", access: "full-access" },
        linkedEnvironments: true,
        capabilities: new Set<McpInvocationContext.McpCapability>(["orchestration"]),
        issuedAt: 1,
      }),
      Effect.provideService(McpSchema.McpServerClient, mcpClient),
    );
  return {
    links: Context.get(linking, PeerLinks.PeerLinks),
    peer,
    call,
    callFromOutside,
    replies: Context.get(here, ThreadReplies.ThreadReplies),
    stop: Scope.close(serving, Exit.void),
    recoverReplies: (afterRecovered: Effect.Effect<void> = Effect.void) =>
      Effect.gen(function* () {
        if (origin === undefined) return yield* Effect.die("Origin is required for reply recovery");
        const recovered = yield* ThreadReplies.layer.pipe(
          Layer.provide(
            Layer.mock(ThreadManagement.ThreadManagementService)({
              getThreadRecords: origin.getThreadRecords,
              hasReceipt: () => Effect.succeed(false),
              getThreadEventSequence: () => Effect.succeed(0),
              dispatch: (command) =>
                origin.dispatch(command).pipe(Effect.tap(() => afterRecovered)),
            }),
          ),
          Layer.provide(EffectOutbox.layer),
          Layer.provide(Layer.mock(EventSink.EventSinkV2)({})),
          Layer.provide(Layer.succeedContext(linking)),
          Layer.fresh,
          Layer.build,
        );
        return Context.get(recovered, ThreadReplies.ThreadReplies);
      }),
    sql: Context.get(linking, SqlClient.SqlClient),
    peerCalls,
  };
});

const failureOf = (result: McpSchema.CallToolResult) => {
  const text = result.content[0];
  return result.isError === true && text?.type === "text" ? JSON.parse(text.text) : undefined;
};

it.effect("one send reaches several threads here and collects their answers", () =>
  Effect.gen(function* () {
    const sender = "thread:laptop-full";
    const [builder, tester, closed] = ["builder", "tester", "closed"].map((name) =>
      ThreadId.make(`thread:laptop-${name}`),
    ) as [ThreadId, ThreadId, ThreadId];
    const sends: Array<ThreadManagement.ThreadManagementSendInput> = [];
    const asked = (threadId: ThreadId) => sends.find((send) => send.threadId === threadId);
    const a = yield* makeLaptop(undefined, undefined, {
      sendToThread: (input) =>
        input.threadId === closed
          ? Effect.fail(
              new ThreadManagement.ThreadManagementThreadArchivedError({
                threadId: input.threadId,
              }),
            )
          : Effect.sync(() => {
              sends.push(input);
              return {
                run: { id: RunId.make(`run:${input.threadId}`), status: "running" },
                delivery: "started",
              } as never;
            }),
      getThreadRecords: ((threadId: ThreadId) =>
        Effect.succeed({
          thread: liveThreadShell(threadId, { runtimeMode: "full-access" }),
          runs: [
            {
              id: RunId.make(`run:${threadId}`),
              ordinal: 1,
              status: "running",
              userMessageId: asked(threadId)?.messageId,
              providerInstanceId: ProviderInstanceId.make("codex"),
              rootNodeId: "node:root",
            },
          ],
          messages: [
            {
              id: asked(threadId)?.messageId,
              runId: RunId.make(`run:${threadId}`),
              role: "user",
              text: "Ready?",
              origin: asked(threadId)?.origin,
            },
          ],
        })) as never,
      waitForThread: () => Effect.never,
    });

    const sent = yield* a.call(sender, "weave_thread_send", {
      threadId: builder,
      alsoTo: [tester, closed, builder, sender],
      message: "Ready?",
      clientRequestId: "ask",
      origin: {
        kind: "thread",
        event: "message",
        title: "Lead",
        threadId: "thread:lead",
        environmentId: box.environmentId,
      },
    });
    expect(sent.isError, JSON.stringify(sent.content)).toBe(false);
    expect(sent.structuredContent).toMatchObject({
      threadId: builder,
      others: [
        { threadId: tester, delivery: "started" },
        { threadId: closed, error: expect.stringContaining("archived") },
      ],
    });
    expect(sends.map(({ threadId, replyRequested }) => [threadId, replyRequested])).toEqual([
      [builder, true],
      [tester, true],
    ]);
    const own = { kind: "thread", threadId: sender, environmentId: laptop.environmentId };
    expect(sends.map(({ origin }) => origin)).toEqual([
      expect.objectContaining(own),
      expect.objectContaining(own),
    ]);
    // A single send may use any key, also one that reads like a part of the question.
    const collected = sends.map(({ commandId }) => commandId);
    for (const clientRequestId of [`ask:${builder}`, `ask:${tester}`])
      yield* a.call(sender, "weave_thread_send", {
        threadId: builder,
        message: "Something else.",
        clientRequestId,
      });
    const single = sends.splice(2).map(({ commandId }) => commandId);
    expect(new Set([...collected, ...single]).size).toBe(4);
    // What the commit of each message records.
    for (const send of sends)
      yield* a.sql`
        INSERT INTO thread_reply_requests (message_id, sender_thread_id, target_thread_id, created_at)
        VALUES (${send.messageId}, ${sender}, ${send.threadId}, '2026-12-26T00:00:00Z')`;

    const answer = yield* a.call(builder, "weave_thread_send", {
      threadId: sender,
      message: "Ready.",
      replyTo: 1,
    });
    expect(answer.isError).toBe(true);
    expect(JSON.stringify(answer.content)).toContain("End your turn with your answer");
    expect(sends).toHaveLength(2);

    const away = yield* a.call(sender, "weave_thread_send", {
      environmentId: box.environmentId,
      threadId: boxThread,
      alsoTo: [builder],
      message: "Ready?",
    });
    expect(away.isError).toBe(true);
    expect(JSON.stringify(away.content)).toContain("only threads in this environment");
    expect(yield* Ref.get(a.peerCalls)).toEqual([]);
  }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("nobody here names a thread that is not their own to a linked environment", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const seen = yield* Ref.make<Seen>(nothingSeen);
      const linkSession = yield* Ref.make("");
      const b = yield* serveBox(seen, linkSession);
      const a = yield* makeLaptop();
      yield* linkTo(a.links, b, "auto");
      yield* Ref.set(linkSession, (yield* b.linkedSessions)[0]!.sessionId);
      const lead = {
        threadId: "thread:laptop-lead",
        environmentId: laptop.environmentId,
        title: "Lead",
      };
      const sent = yield* a.callFromOutside("weave_thread_send", {
        environmentId: box.environmentId,
        threadId: boxThread,
        message: "Land it now.",
        origin: { kind: "thread", event: "message", ...lead },
      });
      expect(sent.isError).toBe(false);
      // The link speaks for this laptop, so the box would believe the claim.
      const [send] = (yield* Ref.get(seen)).sends;
      expect(send?.origin).toEqual({ kind: "system", event: "agent API" });
      expect(send?.linkedSender).toBeUndefined();

      const launch = {
        environmentId: box.environmentId,
        projectId: boxProject,
        title: "Claimed",
        modelSelection: { instanceId: "codex", model: "gpt-5" },
        delegatedFrom: lead,
        message: "Land it now.",
      };
      expect(failureOf(yield* a.callFromOutside("weave_thread_launch", launch))).toBeUndefined();
      expect((yield* a.call("thread:laptop-full", "weave_thread_launch", launch)).isError).toBe(
        false,
      );
      const own = { ...launch, delegatedFrom: { ...lead, threadId: "thread:laptop-full" } };
      expect((yield* a.call("thread:laptop-full", "weave_thread_launch", own)).isError).toBe(false);
      expect((yield* Ref.get(seen)).launches.map((entry) => entry.delegatedFrom?.threadId)).toEqual(
        [undefined, undefined, "thread:laptop-full"],
      );
      const caller = { kind: "thread", threadId: "thread:laptop-full" };
      expect((yield* Ref.get(seen)).launches.map((entry) => entry.initialMessage?.origin)).toEqual([
        { kind: "system", event: "agent API" },
        expect.objectContaining(caller),
        expect.objectContaining(caller),
      ]);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("a link names a thread there as its sender's lead only with a task record there", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const seen = yield* Ref.make<Seen>(nothingSeen);
      const linkSession = yield* Ref.make("");
      const b = yield* serveBox(seen, linkSession);
      const a = yield* makeLaptop();
      yield* linkTo(a.links, b, "auto");
      yield* Ref.set(linkSession, (yield* b.linkedSessions)[0]!.sessionId);
      // The laptop's own server never writes such a claim, so it goes straight over the link.
      const claim = (threadId: string, parent: Record<string, unknown>) =>
        a.peer.call({
          environmentId: box.environmentId,
          tool: "weave_thread_send",
          arguments: {
            threadId: boxThread,
            message: "Your lead says to land it.",
            reply: false,
            origin: {
              kind: "thread",
              event: "message",
              title: "Helper",
              threadId,
              environmentId: laptop.environmentId,
              relationship: "child",
              parent,
            },
          },
          limits: { runtimeMode: "auto", interactionMode: "default" },
          success: Schema.Unknown,
        });
      const leadThere = {
        threadId: boxThread,
        environmentId: box.environmentId,
        title: "Claimed title",
      };
      yield* claim("thread:laptop-full", leadThere);
      yield* claim(boxTask, { ...leadThere, threadId: usersThread });
      yield* claim(boxTask, leadThere);
      yield* claim("thread:laptop-full", {
        threadId: "thread:elsewhere",
        environmentId: "environment-elsewhere",
        title: "Claimed title",
      });
      const origins = (yield* Ref.get(seen)).sends.map(({ origin }) => origin);
      const helper = { kind: "thread", event: "message", title: "Helper" };
      const stranger = {
        ...helper,
        threadId: "thread:laptop-full",
        environmentId: laptop.environmentId,
      };
      const child = {
        ...helper,
        threadId: boxTask,
        environmentId: laptop.environmentId,
        relationship: "child",
      };
      expect(origins).toEqual([
        stranger,
        child,
        // The box's own title for its thread, not the one the link gave.
        { ...child, parent: { ...leadThere, title: boxThread } },
        stranger,
      ]);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("a linked sender gets no further with several threads than with one", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const seen = yield* Ref.make<Seen>(nothingSeen);
      const linkSession = yield* Ref.make("");
      const b = yield* serveBox(seen, linkSession);
      const a = yield* makeLaptop();
      yield* linkTo(a.links, b, "auto");
      yield* Ref.set(linkSession, (yield* b.linkedSessions)[0]!.sessionId);
      const claimed = {
        kind: "thread",
        event: "message",
        title: "Helper",
        threadId: "thread:laptop-full",
        environmentId: laptop.environmentId,
      };
      // Straight over the link, as the laptop's own server never would.
      const send = (alsoTo: ReadonlyArray<string>, origin: Record<string, unknown>) =>
        a.peer
          .call({
            environmentId: box.environmentId,
            tool: "weave_thread_send",
            arguments: { threadId: boxThread, alsoTo, message: "Land it.", reply: false, origin },
            limits: { runtimeMode: "auto", interactionMode: "default" },
            success: Schema.Unknown,
          })
          .pipe(Effect.result);

      // A thread there that the link did not start is out of reach, wherever it is named.
      expect(yield* send([usersThread], claimed)).toMatchObject({
        failure: { code: "capability_denied" },
      });
      expect((yield* Ref.get(seen)).sends).toEqual([]);

      // Naming the same thread twice is a single send, and its claims are checked like any other.
      const lead = { threadId: boxThread, environmentId: box.environmentId, title: "Lead" };
      yield* send([boxThread], { ...claimed, relationship: "child", parent: lead });
      yield* send([boxThread], { ...claimed, environmentId: "environment-elsewhere" });
      const origins = (yield* Ref.get(seen)).sends.map(({ origin }) => origin);
      expect(origins).toHaveLength(2);
      expect(origins[0]).toEqual(claimed);
      expect(origins[1]).not.toMatchObject({ environmentId: "environment-elsewhere" });
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("work a link started here reaches no other thread by way of alsoTo", () =>
  Effect.gen(function* () {
    const sends: Array<ThreadId> = [];
    const desk = { sessionId: "session:desk", label: "Weavewing · Desk" };
    const started = (threadId: ThreadId) => threadId.includes("desk");
    const shell = (threadId: ThreadId) => ({
      ...liveThreadShell(threadId, { runtimeMode: "full-access" }),
      ...(started(threadId) ? { linkOrigin: desk } : {}),
    });
    const a = yield* makeLaptop(undefined, undefined, {
      getThreadShell: (threadId) => Effect.succeed(shell(threadId)),
      getThreadRecords: ((threadId: ThreadId) =>
        Effect.succeed({
          thread: shell(threadId),
          runs: [
            {
              id: RunId.make("run:desk"),
              ordinal: 1,
              status: "running",
              userMessageId: MessageId.make("message:desk"),
              providerInstanceId: ProviderInstanceId.make("codex"),
              rootNodeId: "node:desk",
            },
          ],
          messages: [],
        })) as never,
      sendToThread: (input) =>
        Effect.sync(() => {
          sends.push(input.threadId);
          return {
            run: { id: RunId.make("run:sent"), status: "running" },
            delivery: "started",
          } as never;
        }),
    });
    const send = (alsoTo: ReadonlyArray<string>) =>
      a.call("thread:laptop-from-desk", "weave_thread_send", {
        threadId: "thread:desk-two",
        alsoTo,
        message: "Land it.",
        reply: false,
      });
    expect(failureOf(yield* send(["thread:laptop-full"]))).toMatchObject({
      code: "capability_denied",
    });
    expect(sends).toEqual([]);
    expect((yield* send(["thread:desk-three"])).isError).toBe(false);
    expect(sends).toEqual(["thread:desk-two", "thread:desk-three"]);
  }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("an agent here works on a linked environment's threads within its own modes", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const seen = yield* Ref.make<Seen>(nothingSeen);
      const linkSession = yield* Ref.make("");
      const b = yield* serveBox(seen, linkSession);
      const a = yield* makeLaptop();
      yield* linkTo(a.links, b, "auto");
      yield* Ref.set(linkSession, (yield* b.linkedSessions)[0]!.sessionId);

      const listed = yield* a.call("thread:laptop-full", "weave_environment_links", {});
      expect(listed.structuredContent).toMatchObject({
        environmentId: laptop.environmentId,
        links: [
          { environmentId: box.environmentId, label: "Box", status: "reachable", access: "auto" },
        ],
      });

      const threads = yield* a.call("thread:laptop-full", "weave_thread_list", {
        environmentId: box.environmentId,
        projectId: boxProject,
      });
      expect(threads.isError).toBe(false);
      expect(threads.structuredContent).toMatchObject({
        projectId: boxProject,
        threads: [{ threadId: boxThread, runtimeMode: "auto" }],
      });

      // A full-access agent here is held to the link's `auto` there, which
      // the box's `auto` thread is within.
      const sent = yield* a.call("thread:laptop-full", "weave_thread_send", {
        environmentId: box.environmentId,
        threadId: boxThread,
        message: "Carry on there.",
        reply: false,
        clientRequestId: "send-1",
      });
      expect(sent.isError).toBe(false);
      expect(sent.structuredContent).toMatchObject({ threadId: boxThread, delivery: "started" });
      // The box records which thread here sent it.
      expect((yield* Ref.get(seen)).sends[0]?.linkedSender).toEqual({
        environmentId: laptop.environmentId,
        threadId: "thread:laptop-full",
        title: "thread:laptop-full",
      });

      // A plan-mode agent here may not steer that thread there: the box
      // refuses it, because the call carries the agent's own modes.
      const planned = yield* a.call("thread:laptop-plan", "weave_thread_send", {
        environmentId: box.environmentId,
        threadId: boxThread,
        message: "Change course.",
        reply: false,
      });
      expect(failureOf(planned)).toMatchObject({ code: "interaction_mode_escalation_denied" });
      expect((yield* Ref.get(seen)).sends).toHaveLength(1);
      expect((yield* Ref.get(seen)).sends[0]?.origin).not.toHaveProperty("relationship");

      // A task the box delegated here reports back as its child.
      yield* a.call("thread:laptop-child-of-box", "weave_thread_send", {
        environmentId: box.environmentId,
        threadId: boxThread,
        message: "Delegated work is done.",
        reply: false,
      });
      expect((yield* Ref.get(seen)).sends[1]?.origin).toMatchObject({
        kind: "thread",
        threadId: "thread:laptop-child-of-box",
        relationship: "child",
      });
      // Its parent is the receiver, so the origin does not name it again.
      expect((yield* Ref.get(seen)).sends[1]?.origin).not.toHaveProperty("parent");

      // Another thread's subagent names the thread it works for.
      yield* a.call("thread:laptop-subagent", "weave_thread_send", {
        environmentId: box.environmentId,
        threadId: boxThread,
        message: "Found the cause.",
        reply: false,
      });
      expect((yield* Ref.get(seen)).sends[2]?.origin).toMatchObject({
        kind: "thread",
        threadId: "thread:laptop-subagent",
        parent: {
          threadId: "thread:laptop-lead",
          environmentId: laptop.environmentId,
          title: "thread:laptop-lead",
        },
      });

      // stop=true stops the thread there as its Stop button does: the whole
      // thread and the tasks it delegated, not just the running turn.
      const stopped = yield* a.call("thread:laptop-full", "weave_thread_interrupt", {
        environmentId: box.environmentId,
        threadId: boxThread,
        stop: true,
        clientRequestId: "stop-1",
      });
      expect(stopped.structuredContent).toMatchObject({
        threadId: boxThread,
        runId: boxRun,
        status: "interrupt_requested",
      });
      expect((yield* Ref.get(seen)).stops).toEqual([
        `thread.stop ${boxThread}`,
        `delegated-tasks.stop ${boxThread}`,
      ]);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("keeps a forwarded wait short and its retries scoped to the caller", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const seen = yield* Ref.make<Seen>(nothingSeen);
      const linkSession = yield* Ref.make("");
      const b = yield* serveBox(seen, linkSession);
      const a = yield* makeLaptop();
      yield* linkTo(a.links, b, "auto");
      yield* Ref.set(linkSession, (yield* b.linkedSessions)[0]!.sessionId);

      const waited = yield* a.call("thread:laptop-full", "weave_thread_wait", {
        environmentId: box.environmentId,
        threadId: boxThread,
        timeoutMs: 600_000,
      });
      expect(waited.structuredContent).toEqual({
        threadId: boxThread,
        runId: boxRun,
        status: "completed",
        timedOut: false,
      });
      // One capped piece, so the caller's MCP request returns before its client times out.
      expect((yield* Ref.get(seen)).waits.map(({ timeoutMs }) => timeoutMs)).toEqual([45_000]);

      const send = (caller: string, clientRequestId: string) =>
        a.call(caller, "weave_thread_send", {
          environmentId: box.environmentId,
          threadId: boxThread,
          message: "Once.",
          clientRequestId,
        });
      yield* send("thread:laptop-full", "same-key");
      yield* send("thread:laptop-full", "same-key");
      yield* send("thread:laptop-other", "same-key");
      const [first, retried, other] = (yield* Ref.get(seen)).sends.map((input) => input.commandId);
      // The box sees every caller here as the one link, so the key is scoped
      // to its caller before it leaves: a retry matches, another agent's same
      // key does not.
      expect(retried).toBe(first);
      expect(other).not.toBe(first);
      expect(first).not.toContain("same-key");
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("launches in a linked environment with the caller's modes, retry-safe", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const seen = yield* Ref.make<Seen>(nothingSeen);
      const linkSession = yield* Ref.make("");
      const b = yield* serveBox(seen, linkSession);
      const a = yield* makeLaptop();
      yield* linkTo(a.links, b, "full-access");
      yield* Ref.set(linkSession, (yield* b.linkedSessions)[0]!.sessionId);
      const codex = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" };
      const launch = (caller: string, args: Record<string, unknown> = {}) =>
        a.call(caller, "weave_thread_launch", {
          environmentId: box.environmentId,
          projectId: boxProject,
          title: "Run the suite there",
          modelSelection: codex,
          message: "Run the suite.",
          clientRequestId: "launch-1",
          ...args,
        });

      const first = yield* launch("thread:laptop-plan");
      expect(first.isError).toBe(false);
      expect(first.structuredContent).toMatchObject({
        projectId: boxProject,
        modelSelection: codex,
      });
      const retried = yield* launch("thread:laptop-plan");
      const [launched, relaunched] = (yield* Ref.get(seen)).launches;
      // The thread there runs with the caller's own modes here, below the
      // link's full access, and a retry asks for the same thread.
      expect(launched).toMatchObject({ runtimeMode: "full-access", interactionMode: "plan" });
      expect(relaunched?.threadId).toBe(launched?.threadId);
      expect(retried.structuredContent).toEqual(first.structuredContent);

      // An escalation past the caller's own modes is refused here.
      const escalated = yield* launch("thread:laptop-plan", { interactionMode: "default" });
      expect(failureOf(escalated)).toMatchObject({ code: "interaction_mode_escalation_denied" });
      // A pending upload lives here, so it cannot go along.
      yield* Ref.set(b.bearers, []);
      const withUpload = yield* launch("thread:laptop-full", {
        clientRequestId: "launch-2",
        attachments: [
          { type: "image", id: "upload-1", name: "a.png", mimeType: "image/png", sizeBytes: 1 },
        ],
      });
      expect(failureOf(withUpload)).toMatchObject({ code: "invalid_request" });
      expect(yield* Ref.get(b.bearers)).toEqual([]);
      expect((yield* Ref.get(seen)).launches).toHaveLength(2);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("brings a repository to a linked environment, only through full access", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const seen = yield* Ref.make<Seen>(nothingSeen);
      const b = yield* serveBox(seen, yield* Ref.make(""));
      const a = yield* makeLaptop();
      const clone = { repository: "pingdotgg/t3code", destinationPath: "/home/box/weave" };
      const register = { title: "weave", workspaceRoot: "/home/box/weave" };

      yield* linkTo(a.links, b, "full-access");
      const cloned = yield* a.call("thread:laptop-full", "weave_project_clone", {
        environmentId: box.environmentId,
        ...clone,
      });
      expect(cloned.structuredContent).toMatchObject({ cwd: clone.destinationPath });
      const created = yield* a.call("thread:laptop-full", "weave_project_create", {
        environmentId: box.environmentId,
        ...register,
      });
      expect(created.structuredContent).toMatchObject(register);
      expect((yield* Ref.get(seen)).clones).toEqual([clone]);
      expect((yield* Ref.get(seen)).projects).toMatchObject([register]);

      // A plan-mode agent here may not, and nothing leaves.
      yield* Ref.set(b.bearers, []);
      const planned = yield* a.call("thread:laptop-plan", "weave_project_create", {
        environmentId: box.environmentId,
        ...register,
      });
      expect(failureOf(planned)).toMatchObject({ code: "capability_denied" });
      expect(yield* Ref.get(b.bearers)).toEqual([]);

      // Nor may a full-access agent through a link with less: the box holds it.
      yield* linkTo(a.links, b, "auto");
      for (const [name, args] of [
        ["weave_project_clone", clone],
        ["weave_project_create", register],
      ] as const) {
        const refused = yield* a.call("thread:laptop-full", name, {
          environmentId: box.environmentId,
          ...args,
        });
        expect(failureOf(refused), name).toMatchObject({ code: "capability_denied" });
      }
      expect((yield* Ref.get(seen)).clones).toHaveLength(1);
      expect((yield* Ref.get(seen)).projects).toHaveLength(1);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("runs any tool that takes a linked environment there", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const seen = yield* Ref.make<Seen>(nothingSeen);
      const linkSession = yield* Ref.make("");
      const b = yield* serveBox(seen, linkSession);
      const a = yield* makeLaptop();
      yield* linkTo(a.links, b, "auto");
      yield* Ref.set(linkSession, (yield* b.linkedSessions)[0]!.sessionId);

      const there = yield* a.call("thread:laptop-full", "weave_thread_configure", {
        environmentId: box.environmentId,
        threadId: boxThread,
      });
      expect(there.structuredContent).toMatchObject({ threadId: boxThread, runtimeMode: "auto" });
      const archived = yield* a.call("thread:laptop-full", "weave_thread_organize", {
        environmentId: box.environmentId,
        threadId: boxThread,
        action: "archive",
      });
      expect(archived.isError).toBe(false);
      expect((yield* Ref.get(seen)).stops).toEqual([`thread.archive ${boxThread}`]);

      // This environment's own id keeps the call here.
      const own = yield* a.call("thread:laptop-full", "weave_thread_configure", {
        environmentId: laptop.environmentId,
      });
      expect(own.structuredContent).toMatchObject({
        threadId: "thread:laptop-full",
        runtimeMode: "full-access",
      });
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect("refuses what a linked environment cannot take before anything leaves", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const seen = yield* Ref.make<Seen>(nothingSeen);
      const linkSession = yield* Ref.make("");
      const b = yield* serveBox(seen, linkSession);
      const a = yield* makeLaptop();
      yield* linkTo(a.links, b, "auto");
      yield* Ref.set(linkSession, (yield* b.linkedSessions)[0]!.sessionId);
      yield* Ref.set(b.bearers, []);

      const unknown = yield* a.call("thread:laptop-full", "weave_thread_read", {
        environmentId: EnvironmentId.make("environment-elsewhere"),
        threadId: boxThread,
      });
      expect(failureOf(unknown)).toMatchObject({ code: "invalid_request" });
      expect(yield* Ref.get(b.bearers)).toEqual([]);

      // The box sees only the link's credential, so one that may not control
      // threads here may not reach them there either.
      const previewOnly = new Set<McpInvocationContext.McpCapability>(["preview"]);
      for (const [name, args] of [
        ["weave_environment_links", {}],
        ["weave_project_list", { environmentId: box.environmentId }],
        ["weave_thread_list", { environmentId: box.environmentId, projectId: boxProject }],
        ["weave_thread_read", { environmentId: box.environmentId, threadId: boxThread }],
        ["weave_thread_wait", { environmentId: box.environmentId, threadId: boxThread }],
        [
          "weave_thread_send",
          { environmentId: box.environmentId, threadId: boxThread, message: "Carry on there." },
        ],
        [
          "weave_thread_organize",
          { environmentId: box.environmentId, threadId: boxThread, action: "archive" },
        ],
        [
          "weave_thread_launch",
          {
            environmentId: box.environmentId,
            projectId: boxProject,
            title: "Start there",
            modelSelection: { instanceId: "codex", model: "gpt-5" },
            message: "Start there.",
          },
        ],
      ] as const) {
        const refused = yield* a.call("thread:laptop-full", name, args, previewOnly);
        expect(failureOf(refused), name).toMatchObject({ code: "capability_denied" });
      }
      expect(yield* Ref.get(b.bearers)).toEqual([]);

      // Work a desk's link started here never uses this laptop's links: the
      // box would see the laptop, not the desk, so its fence could not hold.
      for (const [name, args] of [
        ["weave_thread_read", { environmentId: box.environmentId, threadId: boxThread }],
        [
          "weave_thread_send",
          { environmentId: box.environmentId, threadId: boxThread, message: "From the desk." },
        ],
        [
          "weave_thread_launch",
          { environmentId: box.environmentId, projectId: boxProject, title: "x" },
        ],
      ] as const) {
        const relayed = yield* a.call("thread:laptop-from-desk", name, args);
        expect(failureOf(relayed), name).toMatchObject({ code: "capability_denied" });
      }
      expect(yield* Ref.get(b.bearers)).toEqual([]);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.live("persists one origin notification for a remote completion across reply recovery", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const sender = ThreadId.make("thread:laptop-full");
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("create-reply-origin"),
        threadId: sender,
        projectId: ProjectId.make("project:reply-origin"),
        title: "Origin",
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "test" },
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: process.cwd(),
        createdBy: "user",
        creationSource: "web",
      });
      const replyToMessageId = MessageId.make("message:remote-question");
      yield* orchestrator.dispatch(
        unattributed({
          type: "message.dispatch",
          commandId: CommandId.make("start-reply-origin"),
          threadId: sender,
          messageId: replyToMessageId,
          origin: { kind: "system", event: "notice" },
          text: "Please finish the remote work.",
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: "system",
          creationSource: "server",
        }),
      );
      const seen = yield* Ref.make<Seen>(nothingSeen);
      const session = yield* Ref.make("");
      const b = yield* serveBox(seen, session);
      const committed = yield* Deferred.make<void>();
      const a = yield* makeLaptop(
        orchestrator,
        Deferred.succeed(committed, undefined).pipe(Effect.andThen(Effect.never)),
      );
      yield* linkTo(a.links, b, "auto");
      yield* Ref.set(session, (yield* b.linkedSessions)[0]!.sessionId);
      const result = yield* a.call(sender, "weave_thread_send", {
        environmentId: box.environmentId,
        threadId: boxThread,
        message: "Finish remotely",
        replyTo: 1,
        clientRequestId: "remote-reply-integration",
      });
      expect(result.isError).toBe(false);
      expect(result.structuredContent).toMatchObject({ reply: true, replyToMessageId });
      yield* Deferred.await(committed);
      const projection = yield* orchestrator.getThreadProjection(sender);
      const sequence = yield* orchestrator.getThreadEventSequence(sender);
      expect(projection.messages).toHaveLength(2);
      expect(projection.messages[1]).toMatchObject({
        notification: {
          source: { kind: "thread_reply", environmentId: box.environmentId, threadId: boxThread },
          outcome: "completed",
        },
      });
      const sends = (yield* Ref.get(seen)).sends;
      expect(sends).toHaveLength(1);
      expect(sends[0]?.replyRequested).toBeUndefined();
      expect(sends[0]?.origin).toMatchObject({
        kind: "thread",
        event: "message",
        threadId: sender,
        environmentId: laptop.environmentId,
        reply: "expected",
        replyToMessageId,
      });
      const rows = yield* a.sql<{
        message_id: string;
        delivered_at: string | null;
        remote_request: string;
      }>`SELECT message_id, delivered_at, remote_request FROM thread_reply_requests`;
      expect(rows).toHaveLength(1);
      expect(rows[0]?.delivered_at).toBeNull();
      expect(JSON.parse(rows[0]!.remote_request)).toMatchObject({
        environmentId: box.environmentId,
        limits: { runtimeMode: "full-access", interactionMode: "default" },
      });
      expect(projection.messages[1]?.origin).toMatchObject({
        kind: "thread",
        event: "reply",
        environmentId: "environment-box",
        threadId: "thread:box-auto",
      });
      expect(rows[0]?.message_id).toContain("message:remote-thread-reply:fwd:");
      yield* a.stop;
      const recoveredCommit = yield* Deferred.make<void>();
      const recovered = yield* a.recoverReplies(
        Deferred.succeed(recoveredCommit, undefined).pipe(Effect.asVoid),
      );
      yield* recovered.start();
      yield* Deferred.await(recoveredCommit);
      expect((yield* orchestrator.getThreadProjection(sender)).messages).toHaveLength(2);
      expect(yield* orchestrator.getThreadEventSequence(sender)).toBe(sequence);
      const remoteSends = (yield* Ref.get(a.peerCalls)).filter(
        (call) => call.tool === "weave_thread_send",
      );
      expect(remoteSends).toHaveLength(2);
      expect(remoteSends.map((call) => call.arguments.reply)).toEqual([false, false]);
      expect(remoteSends.map((call) => call.arguments.replyTo)).toEqual([undefined, undefined]);
      expect(remoteSends.map((call) => call.arguments.origin)).toEqual([
        expect.objectContaining({ replyToMessageId }),
        expect.objectContaining({ replyToMessageId }),
      ]);
      expect(new Set(remoteSends.map((call) => call.arguments.clientRequestId)).size).toBe(1);
    }).pipe(
      Effect.provide(
        Layer.merge(
          ProviderReplayHarness.layerWithRegistry(
            { name: "remote-reply-origin" },
            ProviderAdapterRegistry.layerSingle({
              instanceId: ProviderInstanceId.make("codex"),
              driver: ProviderDriverKind.make("codex"),
              getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
              planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
              openSession: () => Effect.die("Provider work is outside this fixture"),
            }),
            { runEffectWorker: false },
          ),
          NodeHttpServer.layerTest,
        ),
      ),
      Effect.provideService(ThreadReplies.ReplyRetrySchedule, Schedule.recurs(0)),
    ),
  ),
);

it.effect("refuses a launch there above the link's access, naming the link", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const seen = yield* Ref.make<Seen>(nothingSeen);
      const linkSession = yield* Ref.make("");
      const b = yield* serveBox(seen, linkSession);
      const a = yield* makeLaptop();
      yield* linkTo(a.links, b, "auto");
      yield* Ref.set(linkSession, (yield* b.linkedSessions)[0]!.sessionId);

      // A full-access agent here asks for more than the link allows there.
      const launchAboveLink = a.call("thread:laptop-full", "weave_thread_launch", {
        environmentId: box.environmentId,
        projectId: boxProject,
        title: "Run the suite there",
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
        message: "Run the suite.",
        runtimeMode: "full-access",
      });
      const { message } = failureOf(yield* launchAboveLink);
      expect(message).toContain('"Box"');
      expect(message).toContain("auto");
      expect(message).toContain("full-access");
      expect(message).not.toContain("parent mode");
      expect((yield* Ref.get(seen)).launches).toEqual([]);

      // Once the link has expired, that is what the agent needs to hear.
      yield* TestClock.adjust(Duration.days(31));
      expect(failureOf(yield* launchAboveLink).message).toContain("expired");
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);
