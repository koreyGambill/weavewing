import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import type * as ProviderAdapter from "@weave/provider-core/server/ProviderAdapter";
import {
  CommandId,
  EnvironmentId,
  EventId,
  GroupId,
  MessageId,
  OrchestratorMcpFailure,
  ProfileId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  TurnItemId,
  type GroupCommand,
} from "@weave/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as IdAllocator from "@weave/provider-core/server/IdAllocator";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import { actingFor } from "./callerHome.ts";
import { threadStandIns } from "./threadStandIns.testkit.ts";
import * as AssetSigner from "../assets/AssetSigner.ts";
import { ServerSecretStore } from "../auth/ServerSecretStore.ts";
import { HostResources } from "../resourceTelemetry/HostResources.ts";
import * as ServerConfig from "../config.ts";
import * as Decisions from "../decisions/Decisions.ts";
import { ServerEnvironment, ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import { toolHandlerServices } from "../mcp/toolHandlerServices.testkit.ts";
import * as NotificationService from "../notifications/NotificationService.ts";
import { CodexProviderCapabilitiesV2 } from "../orchestration-v2/Adapters/CodexAdapterV2.ts";
import * as CommandReceiptStore from "../orchestration-v2/CommandReceiptStore.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ApprovalHistory from "../orchestration-v2/ApprovalHistory.ts";
import * as GoalLanes from "../orchestration-v2/groups/GoalLanes.ts";
import * as Groups from "../orchestration-v2/groups/GroupService.ts";
import * as QuestionTargets from "../orchestration-v2/groups/QuestionTargets.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "../orchestration-v2/testkit/ProviderReplayHarness.ts";
import * as Preview from "../preview/Manager.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ThreadReplies from "../orchestration-v2/ThreadReplies.ts";
import { EnvironmentThemeService } from "../environmentTheme.ts";
import { PeerLinkRequests } from "../peer/PeerLinkRequests.ts";
import { PeerForwarding } from "../peer/PeerForwarding.ts";
import { PeerLinks } from "../peer/PeerLinks.ts";
import { PreviewBrowser } from "../preview/PreviewBrowser.ts";
import { ProviderRegistry } from "../provider/ProviderRegistry.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import * as ThreadSearch from "../orchestration-v2/ThreadSearch.ts";
import { CalendarService } from "../calendar/CalendarService.ts";
import * as CommentService from "../comments/CommentService.ts";
import { DevelopmentEnvironmentCheckouts } from "../developmentEnvironments/DevelopmentEnvironmentCheckouts.ts";
import { DevelopmentEnvironmentHolds } from "../developmentEnvironments/DevelopmentEnvironmentHolds.ts";
import * as DevelopmentEnvironments from "../developmentEnvironments/DevelopmentEnvironments.ts";
import { ProjectEnrichmentService } from "../project/ProjectEnrichmentService.ts";
import { layer as projectServiceLayer } from "../project/ProjectService.ts";
import * as LegacyV1ThreadImporter from "../orchestration-v2/legacy/LegacyV1ThreadImporter.ts";
import { TerminalManager } from "../terminal/Manager.ts";
import { WorktreeRemovalOwnership } from "../vcs/worktreeRemoval.ts";
import { WorkspacePaths } from "../workspace/WorkspacePaths.ts";
import { XwingEnvironmentPull } from "../peer/XwingEnvironmentPull.ts";
import { SourceControlRepositoryService } from "../sourceControl/SourceControlRepositoryService.ts";
import { GitWorkflowService } from "../git/GitWorkflowService.ts";
import { GitVcsDriver } from "../vcs/GitVcsDriver.ts";
import { ManagedProjectFolders } from "../project/ManagedProjectFolders.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import { PullRequestReviewGuideService } from "../pullRequest/PullRequestReviewGuideService.ts";
import { PullRequestReviewGuideRepository } from "../persistence/PullRequestReviewGuides.ts";
import { ProviderInstanceRegistry } from "../provider/ProviderInstanceRegistry.ts";
import { RepositoryIdentityResolver } from "../project/RepositoryIdentityResolver.ts";
import * as ScheduledTasks from "../scheduledTasks/ScheduledTaskService.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import { SecretRequests } from "../secrets/SecretRequests.ts";
import { ThreadLaunchService } from "../orchestration-v2/ThreadLaunchService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ThreadRecord from "../threadRecord/ThreadRecord.ts";
import * as ThreadWorkspace from "../threadWorkspace/ThreadWorkspace.ts";
import { TicketTracker } from "../ticketTracker/TicketTracker.ts";

// The real services over a database that holds two profiles, for tests of what crosses between them.

/** Stands in everything the other profile holds, and nowhere else. */
export const SECRET = "Zephyrquartz";

export const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "gpt-5" };
export const projectId = ProjectId.make("project:every-tool");
export const environmentId = EnvironmentId.make("environment:every-tool");
const [arc, goal, hiddenArc, hiddenGoal, fresh] = [1, 2, 3, 4, 5].map((n) =>
  GroupId.make(`00000000-0000-4000-8000-00000000000${n}`),
) as [GroupId, GroupId, GroupId, GroupId, GroupId];
export { arc, fresh, hiddenArc, hiddenGoal };
export const caller = ThreadId.make("thread:caller");
export const hidden = ThreadId.make("thread:hidden");
/** Shares the profile of `hidden` until that one moves away. */
export const peer = ThreadId.make("thread:peer");
export const hiddenChannel = "00000000-0000-4000-8000-00000000000a";
export const hiddenTask = "scheduled-task:hidden";
export const hiddenOverride = "00000000-0000-4000-8000-000000000009";
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No provider process needed for these commands"),
} as ProviderAdapter.ProviderAdapterV2["Service"];

const enrichment = {
  repositoryIdentity: null,
  faviconPath: null,
  repositoryIdentityResolved: true,
};

/** What each thread holds in its terminals, previews and devices. */
export const heldByThreads = () =>
  threadStandIns((threadId) => (threadId === hidden ? SECRET : "Own"));

export const makeLayer = (root: string, standIns = heldByThreads()) => {
  const database = SqlitePersistence.layerFromPath(`${root}/state.sqlite`).pipe(
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
  const config = ServerConfig.layerTest(root, root).pipe(Layer.provide(NodeServices.layer));
  const settings = ServerSettings.layerTest({ goalPlansEnabled: true });
  const threads = ThreadManagement.layer.pipe(
    Layer.provide(CommandReceiptStore.layer.pipe(Layer.provide(database))),
    Layer.provideMerge(
      Layer.mergeAll(
        ProviderReplayHarness.layerWithRegistry(
          { name: "every-tool" },
          ProviderAdapterRegistry.layerFromAdapters([adapter]),
          { databaseLayer: database, runEffectWorker: false },
        ),
        settings,
      ),
    ),
  );
  const base = Layer.mergeAll(
    database,
    ProjectStore.layer.pipe(Layer.provide(database)),
    config,
    Layer.mock(TicketTracker)({
      isClosed: () => Effect.succeed(null),
      get: () => Effect.succeed(null),
    }),
    NodeServices.layer,
    NodeCrypto.layer,
  );
  const notifications = NotificationService.layer.pipe(Layer.provide(base));
  const tasks = ScheduledTasks.layer.pipe(
    Layer.provide(notifications),
    Layer.provide(threads),
    Layer.provide(
      Layer.mergeAll(
        base,
        settings,
        ManagedPolicy.layerTest(),
        Layer.succeed(Scheduler.Scheduler, { register: () => Effect.void }),
        Layer.mock(ManagedProjectFolders)({
          namedProjectsRoot: "/projects",
          isScratchProject: () => Effect.succeed(false),
        }),
        Layer.mock(SecretRequests)({}),
        Layer.mock(ThreadLaunchService)({ launch: () => Effect.die("No run is started here") }),
      ),
    ),
  );
  const comments = CommentService.layer.pipe(
    Layer.provide(threads),
    Layer.provide(
      Layer.mergeAll(
        base,
        settings,
        Layer.mock(GitVcsDriver)({}),
        Layer.mock(PullRequestReviewGuideRepository)({}),
        Layer.mock(RepositoryIdentityResolver)({}),
        Layer.mock(ProviderInstanceRegistry)({}),
      ),
    ),
  );
  const records = ThreadRecord.layer.pipe(Layer.provide(Layer.merge(base, threads)));
  const projects = projectServiceLayer.pipe(
    Layer.provide(LegacyV1ThreadImporter.layer),
    Layer.provide(IdAllocator.layer),
    Layer.provide(threads),
    Layer.provide(
      Layer.mergeAll(
        base,
        settings,
        Layer.mock(ProjectEnrichmentService)({
          getAvailable: () => Effect.succeed(enrichment),
          peek: () => Effect.succeed(enrichment),
          readRepositoryIdentity: () => Effect.succeed(null),
          invalidate: () => Effect.void,
        }),
        Layer.mock(WorkspacePaths)({
          normalizeWorkspaceRoot: (workspaceRoot) => Effect.succeed(workspaceRoot),
        }),
      ),
    ),
  );
  const services = Layer.mergeAll(
    threads,
    tasks,
    comments,
    notifications,
    ThreadSearch.layer.pipe(Layer.provide(base)),
    Preview.layer.pipe(Layer.provide(base)),
    GoalLanes.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          base,
          settings,
          Layer.succeed(ServerEnvironmentIdentity, {
            getEnvironmentId: Effect.succeed(environmentId),
          }),
        ),
      ),
    ),
    ThreadReplies.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          base,
          threads,
          Layer.mock(PeerMcpClient.PeerMcpClient)({}),
          Layer.mock(ServerEnvironment)({ getEnvironmentId: Effect.succeed(environmentId) }),
        ),
      ),
    ),
    DevelopmentEnvironments.layer.pipe(
      Layer.provide(threads),
      Layer.provide(
        Layer.mergeAll(
          base,
          projects,
          Layer.mock(ManagedProjectFolders)({ namedProjectsRoot: "/projects" }),
          Layer.mock(DevelopmentEnvironmentCheckouts)({ list: () => Effect.succeed([]) }),
          Layer.mock(TerminalManager)({}),
          Layer.mock(DevelopmentEnvironmentHolds)({}),
          Layer.mock(WorkspacePaths)({}),
          Layer.mock(GitVcsDriver)({
            removeWorktree: (_input, beforeRemove) => (beforeRemove ?? Effect.void) as never,
          }),
          Layer.succeed(WorktreeRemovalOwnership, {} as never),
        ),
      ),
    ),
    Layer.mock(ManagedProjectFolders)({
      namedProjectsRoot: "/projects",
      isScratchProject: () => Effect.succeed(false),
    }),
    Layer.mock(CalendarService)({
      agenda: ({ startDate, endDate }) =>
        Effect.succeed({
          startDate,
          endDate,
          timeZone: "UTC",
          truncated: false,
          subscriptions: [],
          events: [
            {
              id: "visit",
              subscriptionId: "office",
              title: "Office visit",
              allDay: true,
              start: startDate,
              end: endDate,
              status: "confirmed",
              recurring: false,
            },
          ],
        }),
    }),
    projects,
    records,
    Layer.mock(ServerEnvironment)({
      getEnvironmentId: Effect.succeed(environmentId),
      getDescriptor: Effect.succeed({
        environmentId,
        label: "Workshop",
        serverVersion: "1",
        platform: { os: "linux", arch: "x64" },
      } as never),
    }),
    standIns.layer,
    Layer.mock(ProviderRegistry)({
      getProviders: Effect.succeed([
        {
          instanceId,
          driver: ProviderDriverKind.make("codex"),
          enabled: true,
          installed: true,
          version: "1",
          status: "ready",
          auth: { status: "authenticated" },
          checkedAt: "2026-12-29T09:00:00.000Z",
          models: [{ slug: "gpt-5", name: "GPT-5", isCustom: false, capabilities: null }],
          slashCommands: [],
          skills: [],
        },
      ]),
    }),
    Layer.mock(PeerForwarding)({
      links: () => Effect.succeed({ environmentId, links: [], notListed: "Ask the user." }),
    }),
    // Creates the thread as the real launch does, and starts nothing.
    Layer.effect(
      ThreadLaunchService,
      Effect.map(ThreadManagement.ThreadManagementService, (management) =>
        ThreadLaunchService.of({
          launch: (input) => {
            const threadId = input.threadId ?? ThreadId.make(`thread:${input.commandId}`);
            return management
              .dispatch({
                type: "thread.create",
                commandId: input.commandId,
                threadId,
                projectId: input.projectId,
                title: input.title,
                modelSelection: input.modelSelection,
                runtimeMode: input.runtimeMode,
                interactionMode: input.interactionMode,
                branch: null,
                worktreePath: null,
                createdBy: input.createdBy,
                creationSource: input.creationSource,
              })
              .pipe(
                Effect.andThen(management.getThreadProjection(threadId)),
                Effect.map((projection) => ({
                  threadId,
                  projection,
                  resumed: false,
                })),
                Effect.orDie,
              );
          },
        } as Partial<ThreadLaunchService["Service"]> as ThreadLaunchService["Service"]),
      ),
    ).pipe(Layer.provide(threads)),
    Layer.mock(GitWorkflowService)({
      localStatus: () =>
        Effect.succeed({
          isRepo: false,
          hasPrimaryRemote: false,
          isDefaultRef: false,
          refName: null,
          hasWorkingTreeChanges: false,
          workingTree: { files: [], insertions: 0, deletions: 0 },
        }),
    }),
    // A guide belongs to its pull request, whoever asks.
    Layer.mock(PullRequestReviewGuideService)({
      get: () => Effect.succeed({ guide: null, run: null, currentHeadSha: null }),
    }),
    // These two work on the whole computer, and are given no thread.
    Layer.mock(SourceControlRepositoryService)({
      cloneRepository: ({ destinationPath, remoteUrl }) =>
        Effect.succeed({ cwd: destinationPath, remoteUrl: remoteUrl!, repository: null }),
    }),
    Layer.mock(XwingEnvironmentPull)({
      pull: () =>
        Effect.fail(
          new OrchestratorMcpFailure({ code: "invalid_request", message: "It is not linked." }),
        ),
    }),
    Layer.mock(PreviewBrowser)({ installed: Effect.succeedNone }),
    AssetSigner.layer.pipe(
      Layer.provide(
        Layer.mock(ServerSecretStore)({
          getOrCreateRandom: (_name, bytes) => Effect.succeed(new Uint8Array(bytes)),
        }),
      ),
    ),
    Layer.mock(HostResources)({
      read: Effect.succeed({
        sampledAt: 0,
        cpuUtilization: null,
        cpuCount: 1,
        availableMemoryBytes: 1,
        totalMemoryBytes: 1,
      }),
    }),
    Layer.mock(PeerLinks)({ list: Effect.succeed([]), unlink: () => Effect.succeed(true) }),
    Layer.mock(PeerLinkRequests)({
      request: () => Effect.succeed({ status: "pending", turnItemId: TurnItemId.make("card") }),
    }),
    Layer.mock(EnvironmentThemeService)({
      apply: () => Effect.void,
      read: () => Effect.succeed({ current: "default", themes: [] }),
    }),
    QuestionTargets.layer.pipe(Layer.provide(base)),
    ApprovalHistory.layer.pipe(Layer.provide(base)),
    Decisions.layer.pipe(Layer.provide(Layer.merge(base, records))),
    ThreadWorkspace.layer.pipe(
      Layer.provide(QuestionTargets.layer.pipe(Layer.provide(base))),
      Layer.provide(Layer.merge(base, threads)),
    ),
    Groups.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          base,
          settings,
          notifications,
          threads,
          Layer.succeed(ServerEnvironmentIdentity, {
            getEnvironmentId: Effect.succeed(environmentId),
          }),
        ),
      ),
    ),
  );
  return McpHttpServer.layerTools.pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provideMerge(services),
    Layer.provide(toolHandlerServices),
    Layer.provideMerge(base),
  );
};

/** The two profiles, each with a thread that said something, an arc and a goal. */
export const seed = Effect.fnUntraced(function* (root: string) {
  const sql = yield* SqlClient.SqlClient;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const groups = yield* Groups.GroupService;
  const now = yield* DateTime.now;
  const at = DateTime.formatIso(now);
  yield* sql`INSERT INTO profiles VALUES ('work', 'Work', 's', 'c', 0, 1, ${at}, ${at}),
    ('personal', 'Personal', 's', 'c', 1, 0, ${at}, ${at})`;
  yield* (yield* EventSink.EventSinkV2).commitProjectCommand({
    commandId: CommandId.make("create-project"),
    projectId,
    commandType: "project.create",
    acceptedAt: now,
    event: {
      eventId: EventId.make("create-project"),
      type: "project.created",
      aggregateKind: "project",
      aggregateId: projectId,
      occurredAt: at,
      commandId: CommandId.make("create-project"),
      causationEventId: null,
      correlationId: null,
      metadata: {},
      payload: {
        projectId,
        workspaceRoot: root,
        title: "Every tool",
        defaultModelSelection: null,
        scripts: [],
        createdAt: at,
        updatedAt: at,
      },
    },
  });
  const personal = ProfileId.make("personal");
  for (const [threadId, name, home] of [
    [caller, "Office", undefined],
    [hidden, SECRET, personal],
    [peer, "Garden", personal],
  ] as const) {
    yield* threads.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`create:${threadId}`),
      threadId,
      projectId,
      ...(home === undefined ? {} : { homeProfileId: home }),
      title: `${name} thread`,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
      initialMessage: {
        messageId: MessageId.make(`said:${threadId}`),
        origin: { kind: "user" },
        text: `The lighthouse of ${name}`,
        attachments: [],
        workspaceStrategy: { type: "root" },
      },
    });
  }
  // It waits behind the first message, so the tool that lists a queue has something to show.
  yield* threads.dispatch({
    type: "message.dispatch",
    commandId: CommandId.make("queue:hidden"),
    threadId: hidden,
    messageId: MessageId.make("queued:hidden"),
    origin: { kind: "user" },
    text: `Next, ${SECRET}`,
    attachments: [],
    modelSelection,
    dispatchMode: { type: "queue_after_active" },
    createdBy: "user",
    creationSource: "web",
  });
  const create = (groupId: GroupId, name: string, rest: object) =>
    ({ type: "group.create", groupId, name, ...rest }) as GroupCommand;
  yield* groups.dispatch(
    {
      commandId: CommandId.make("arcs"),
      commands: [
        create(arc, "Office arc", { kind: "initiative", homeProjectId: projectId }),
        create(goal, "Office goal", { kind: "goal", parentId: arc }),
        create(hiddenArc, `${SECRET} arc`, {
          kind: "initiative",
          homeProjectId: projectId,
          homeProfileId: personal,
        }),
        create(hiddenGoal, `${SECRET} goal`, { kind: "goal", parentId: hiddenArc }),
        { type: "membership.add", groupId: arc, threadId: caller },
        { type: "group.set-lead", groupId: arc, threadId: caller },
        { type: "membership.add", groupId: hiddenArc, threadId: hidden },
        { type: "group.set-lead", groupId: hiddenArc, threadId: hidden },
      ],
    },
    { kind: "user" },
  );
  // It reaches the whole project, which both profiles work in.
  yield* (yield* ThreadRecord.ThreadRecord).applyOverride(
    {
      threadId: hidden,
      id: hiddenOverride,
      override: { label: SECRET, appliesTo: "A", text: SECRET, until: "2999-01-01T00:00:00.000Z" },
      scope: "project",
      reason: "R",
    } as never,
    hidden,
    Effect.void,
  );
  const notifications = yield* NotificationService.NotificationService;
  yield* notifications
    .postChannel(
      { name: "hidden-channel", title: SECRET, body: SECRET },
      { kind: "agent", id: hidden },
      { origin: { runtimeMode: "full-access", interactionMode: "default" } },
    )
    .pipe(actingFor({ threadId: hidden }));
  yield* sql`UPDATE channels SET id = ${hiddenChannel} WHERE slug = 'hidden-channel'`;
  yield* sql`UPDATE channel_profiles SET channel_id = ${hiddenChannel}`;
  yield* sql`UPDATE notifications SET channel_id = ${hiddenChannel} WHERE title = ${SECRET}`;
  yield* (yield* Preview.PreviewManager).open({
    threadId: hidden,
    url: `http://localhost:3000/${SECRET}`,
  });
  const { upsert } = yield* ScheduledTasks.ScheduledTaskService;
  const { task } = yield* upsert({
    title: SECRET,
    prompt: SECRET,
    enabled: true,
    projectId,
    homeProfileId: personal,
    schedule: { type: "interval", everyMs: 86_400_000 },
    workspaceStrategy: { type: "root" },
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
  } as never);
  yield* sql`UPDATE scheduled_tasks SET task_id = ${hiddenTask} WHERE task_id = ${task.id}`;
});
