import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import type * as ProviderAdapter from "@weave/provider-core/server/ProviderAdapter";
import {
  CommandId,
  EnvironmentId,
  EventId,
  GroupId,
  MessageId,
  ProfileId,
  ProjectId,
  ProviderDriverKind,
  ScheduledTaskId,
  ProviderInstanceId,
  ThreadId,
  type GroupCommand,
} from "@weave/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as IdAllocator from "@weave/provider-core/server/IdAllocator";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";
import * as Statement from "effect/sql/Statement";
import { McpSchema, McpServer } from "effect/ai";

import { actingFor, theUser } from "./callerHome.ts";
import * as ServerConfig from "../config.ts";
import * as Decisions from "../decisions/Decisions.ts";
import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import { toolHandlerServices } from "../mcp/toolHandlerServices.testkit.ts";
import * as NotificationService from "../notifications/NotificationService.ts";
import { CodexProviderCapabilitiesV2 } from "../orchestration-v2/Adapters/CodexAdapterV2.ts";
import * as CommandReceiptStore from "../orchestration-v2/CommandReceiptStore.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ApprovalHistory from "../orchestration-v2/ApprovalHistory.ts";
import * as Groups from "../orchestration-v2/groups/GroupService.ts";
import { ALERTS_ID } from "./channels.ts";
import * as QuestionTargets from "../orchestration-v2/groups/QuestionTargets.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "../orchestration-v2/testkit/ProviderReplayHarness.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ThreadSearch from "../orchestration-v2/ThreadSearch.ts";
import { CalendarService } from "../calendar/CalendarService.ts";
import * as CommentService from "../comments/CommentService.ts";
import { DevelopmentEnvironmentCheckouts } from "../developmentEnvironments/DevelopmentEnvironmentCheckouts.ts";
import { DevelopmentEnvironmentHolds } from "../developmentEnvironments/DevelopmentEnvironmentHolds.ts";
import * as DevelopmentEnvironments from "../developmentEnvironments/DevelopmentEnvironments.ts";
import { ProjectEnrichmentService } from "../project/ProjectEnrichmentService.ts";
import {
  ProjectService,
  layer as projectServiceLayer,
  PROJECT_USED_ELSEWHERE,
} from "../project/ProjectService.ts";
import { isCheckpointRestoreIsolated } from "../orchestration-v2/CheckpointRestoreSafety.ts";
import * as LegacyV1ThreadImporter from "../orchestration-v2/legacy/LegacyV1ThreadImporter.ts";
import { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import { TerminalManager } from "../terminal/Manager.ts";
import { WorktreeRemovalOwnership } from "../vcs/worktreeRemoval.ts";
import { WorkspacePaths } from "../workspace/WorkspacePaths.ts";
import { GitVcsDriver } from "../vcs/GitVcsDriver.ts";
import { ManagedProjectFolders } from "../project/ManagedProjectFolders.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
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

// Every tool an agent can call, over real services and a database that holds two profiles. A new
// tool is called too, with ids of the other profile wherever its input names a thread or goal.

/** Stands in everything the other profile holds, and nowhere else. */
const SECRET = "Zephyrquartz";

const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "gpt-5" };
const projectId = ProjectId.make("project:every-tool");
const environmentId = EnvironmentId.make("environment:every-tool");
const [arc, goal, hiddenArc, hiddenGoal, fresh] = [1, 2, 3, 4, 5].map((n) =>
  GroupId.make(`00000000-0000-4000-8000-00000000000${n}`),
) as [GroupId, GroupId, GroupId, GroupId, GroupId];
const caller = ThreadId.make("thread:caller");
const hidden = ThreadId.make("thread:hidden");
/** Shares the profile of `hidden` until that one moves away. */
const peer = ThreadId.make("thread:peer");
const hiddenChannel = "00000000-0000-4000-8000-00000000000a";
const hiddenTask = "scheduled-task:hidden";
const hiddenOverride = "00000000-0000-4000-8000-000000000009";
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No provider process needed for these commands"),
} as ProviderAdapter.ProviderAdapterV2["Service"];

/** What a parameter of this name is given, so that it points into the other profile. */
const POINTS_ACROSS: Readonly<Record<string, unknown>> = {
  threadId: hidden,
  leadThreadId: hidden,
  targetThreadId: hidden,
  threadIds: [hidden],
  goalId: hiddenGoal,
  groupId: hiddenGoal,
  initiativeId: hiddenArc,
  parentId: hiddenArc,
};

/** What a tool needs besides, one call per entry. A tool without an entry gets only the above. */
const CALLS: Readonly<Record<string, ReadonlyArray<Record<string, unknown>>>> = {
  weave_thread_list: [{}, { titleContains: SECRET }],
  weave_thread_search: [{ query: SECRET }, { query: "lighthouse" }],
  weave_thread_read: [{ view: "messages" }],
  weave_thread_send: [{ message: "Hello", reply: false }],
  weave_thread_wait: [{ timeoutMs: 1 }],
  weave_thread_update: [{ action: "rename", title: "Taken over" }],
  weave_thread_organize: [{ action: "archive" }, { action: "pin" }],
  weave_thread_transfer: [{ action: "fork" }, { action: "status" }],
  weave_queue: [{ action: "list" }],
  weave_pending_request: [{ action: "list" }],
  weave_group_list: [
    { groupId: undefined, goalId: undefined, leadThreadId: undefined },
    { groupId: undefined, leadThreadId: undefined },
    { groupId: undefined, goalId: undefined },
    { goalId: undefined, leadThreadId: undefined, groupId: hiddenArc },
    {
      groupId: undefined,
      goalId: undefined,
      leadThreadId: undefined,
      history: { initiativeId: hiddenArc },
    },
  ],
  weave_thread_group_update: [
    { action: "add" },
    { action: "add", groupId: arc },
    { action: "rename", name: "Taken over" },
    { action: "set_notes", notes: "Taken over" },
    { action: "create_goal", groupId: fresh, name: "Inside", purpose: "Taken over" },
    { action: "move", groupId: arc },
  ],
  weave_goal_plan: [{ phases: [{ name: "Build" }] }],
  weave_goal_review: [{ action: "offer", question: "Good?" }],
  weave_thread_send_attachments: [
    {
      attachments: [{ type: "file", id: "a", name: "a.txt", mimeType: "text/plain", sizeBytes: 1 }],
    },
  ],
  weave_workflow_stop: [{ subagentId: "node:x" }],
  weave_xwing_environment_select: [{ xwingEnvironmentId: "0123456789abcdef" }],
  weave_notify: [{ title: "T", importance: "important" }],
  link_pull_requests: [{ urls: ["https://github.com/example/app/pull/1"] }],
  unlink_pull_requests: [{ states: ["open"] }],
  list_update: [{ expectedRevision: 0, changes: [], summaryNotes: "Taken over" }],
  override_update: [
    {
      id: hiddenOverride,
      expectedRevision: 1,
      override: { label: "L", appliesTo: "A", text: "T", until: "2999-01-01T00:00:00.000Z" },
      reason: "R",
    },
  ],
  // The thread it belongs to has changed it once by then.
  override_end: [{ id: hiddenOverride, expectedRevision: 2, reason: "R" }],
  weave_channel_read: [{}, { name: "alerts" }, { name: "hidden-channel" }],
  weave_channel_post: [{ name: "hidden-channel", title: "Taken over", body: "B" }],
  weave_channel_answer: [{ channelId: hiddenChannel, postId: 1, body: "Taken over" }],
  thread_record_read: [{}],
  thread_record_preview: [{}],
  override_apply: [
    {
      override: { label: "L", appliesTo: "A", text: "T", until: "2999-01-01T00:00:00.000Z" },
      reason: "R",
    },
  ],
  list_scheduled_tasks: [{}],
  schedule_task: [{ scheduledTaskId: hiddenTask, title: "Taken over" }],
  run_scheduled_task_now: [{ taskId: hiddenTask }],
  delete_scheduled_task: [{ scheduledTaskId: hiddenTask }],
  comment_read: [{ ids: ["C1"] }, { open: true }],
  // The id of a task that no thread of this profile has.
  task_status: [{ taskId: "node:hidden" }],
  task_progress: [{ taskId: "node:hidden" }],
  task_cancel: [{ taskId: "node:hidden" }],
  delegate_task: [
    { task: "Look around", target: { provider: "codex", model: "gpt-5" } },
    { task: "Look around", context: { threadId: hidden } },
  ],
  thread_brief_write: [{ text: "Taken over", expectedRevision: 0 }],
  artifact_write: [{ title: "T", format: "markdown", content: "C", expectedRevision: 0 }],
  artifact_read: [{ id: "A1" }],
  weave_project_read: [{ projectId }],
  weave_approval_list: [{}, { allThreads: true }],
  weave_alert_update: [{ channelId: ALERTS_ID, postId: 1, takeOn: true }],
  weave_project_update: [
    { projectId, archived: true },
    { projectId, workspaceRoot: "/elsewhere" },
  ],
  weave_project_delete: [{ projectId }, { projectId, force: true }],
};

/** Why a call says nothing about what the tool would have shown. */
const doubtOf = (result: string) =>
  /Tool '\w+' not found/.test(result)
    ? "not offered to this caller"
    : /InvalidParams/.test(result)
      ? "called without valid arguments"
      : /Internal error|internal server error/.test(result)
        ? "a service behind it is a stand-in"
        : undefined;

/**
 * The tools this test says nothing about, with the first reason found. All others answered over the
 * real services and changed nothing of the other profile. Only those in `SHOWS_ITS_OWNER` also had
 * something private that they could have shown.
 */
const UNPROVEN: Readonly<Record<string, ReadonlyArray<string>>> = {
  "a service behind it is a stand-in": [
    "delegate_task",
    "device_close",
    "device_list",
    "device_open",
    "device_screenshot",
    "orchestrator_capabilities",
    "preview_open",
    "preview_recording_start",
    "preview_recording_stop",
    "preview_snapshot",
    "preview_status",
    "terminal_list",
    "weave_environment_link",
    "weave_environment_links",
    "weave_environment_preferences_update",
    "weave_environment_read",
    "weave_preview_list",
    "weave_theme_read",
    "weave_xwing_environment_list",
  ],
  "called without valid arguments": [
    "answer_give",
    "comment_post",
    "context_rewind",
    "context_rewind_turn",
    "create_threads",
    "design_ask",
    "flag_for_user",
    "html_render",
    "preview_act",
    "preview_dialog",
    "preview_evaluate",
    "preview_navigate",
    "preview_resize",
    "preview_set_appearance",
    "preview_wait_for",
    "question_ask",
    "question_update",
    "request_secret",
    "respond_monitoring_advisory",
    "send_to_user",
    "set_wake",
    "terminal_read",
    "terminal_send",
    "thread_record_add",
    "thread_record_retire",
    "thread_record_revise",
    "weave_attachment_discard",
    "weave_attachment_prepare_upload",
    "weave_background_wait",
    "weave_environment_unlink",
    "weave_preview_close",
    "weave_project_clone",
    "weave_project_create",
    "weave_thread_launch",
    "weave_worktree_handoff",
    "weave_xwing_environment_pull",
    "weave_xwing_environment_threads",
    "write_pull_request_guides",
  ],
  "not offered to this caller": [
    "comment_answer",
    "comment_read",
    "enable_mcp_server",
    "report_goal_look",
    "weave_channel_alert",
    "weave_goal_plan",
    "weave_thread_handoff_check",
    "weave_thread_handoff_receive",
    "weave_xwing_environment_capture",
  ],
};

/** The tools that showed the private item to an agent of its own profile, and to no other. */
const SHOWS_ITS_OWNER = [
  "list_scheduled_tasks",
  "schedule_task",
  "thread_brief_read",
  "thread_record_preview",
  "thread_record_read",
  "weave_channel_read",
  "weave_group_list",
  "weave_thread_list",
  "weave_thread_read",
  "weave_thread_search",
];

const mcpClient = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "every-tool", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "every-tool", version: "1" },
  },
  getClient: Effect.die("unused"),
});

const enrichment = {
  repositoryIdentity: null,
  faviconPath: null,
  repositoryIdentityResolved: true,
};

const makeLayer = (root: string) => {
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
  const services = Layer.mergeAll(
    threads,
    tasks,
    comments,
    notifications,
    ThreadSearch.layer.pipe(Layer.provide(base)),
    DevelopmentEnvironments.layer.pipe(
      Layer.provide(threads),
      Layer.provide(
        Layer.mergeAll(
          base,
          Layer.mock(ProjectService)({}),
          Layer.mock(ManagedProjectFolders)({ namedProjectsRoot: "/projects" }),
          Layer.mock(DevelopmentEnvironmentCheckouts)({}),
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
    projectServiceLayer.pipe(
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
    ),
    records,
    QuestionTargets.layer.pipe(Layer.provide(base)),
    ApprovalHistory.layer.pipe(Layer.provide(base)),
    Decisions.layer.pipe(Layer.provide(Layer.merge(base, records))),
    ThreadWorkspace.layer.pipe(Layer.provide(Layer.merge(base, threads))),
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
const seed = Effect.fnUntraced(function* (root: string) {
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

/** Everything stored about the other profile, whoever would have changed it. */
const stored = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return {
    events: yield* sql`SELECT * FROM orchestration_v2_events WHERE thread_id = ${hidden}`,
    groups: yield* sql`SELECT * FROM orchestration_group_projection
      WHERE group_id IN (${hiddenArc}, ${hiddenGoal})
        OR json_extract(payload_json, '$.parentId') IN (${hiddenArc}, ${hiddenGoal})`,
    members: yield* sql`SELECT * FROM orchestration_group_membership_projection
      WHERE thread_id = ${hidden} OR group_id IN (${hiddenArc}, ${hiddenGoal})`,
    records: yield* sql`SELECT * FROM thread_record_revisions WHERE thread_id = ${hidden}`,
    channel: yield* sql`SELECT * FROM channels WHERE id = ${hiddenChannel}`,
    posts: yield* sql`SELECT * FROM notifications WHERE channel_id = ${hiddenChannel}`,
    answers: yield* sql`SELECT * FROM channel_replies`,
    tasks: yield* sql`SELECT * FROM scheduled_tasks WHERE task_id = ${hiddenTask}`,
  };
});

/** Calls tools as the agent of a thread, over the same server that agents reach. */
const toolCaller = Effect.gen(function* () {
  const server = yield* McpServer.McpServer;
  const callAs = (
    threadId: ThreadId,
    name: string,
    args: Record<string, unknown>,
    special: Partial<McpInvocationContext.McpInvocationScope> = {},
  ) =>
    server.callTool({ name, arguments: args }).pipe(
      Effect.provideService(McpInvocationContext.McpInvocationContext, {
        environmentId,
        requestNamespace: "every-tool",
        thread: { threadId, providerSessionId: "s", providerInstanceId: instanceId },
        client: undefined,
        capabilities: new Set<McpInvocationContext.McpCapability>([
          "orchestration",
          "worktree",
          "pull-requests",
          "terminal",
          "preview",
          "device",
          "questions",
          "context-rewind",
          "context-rewind-turn",
        ]),
        issuedAt: 1,
        ...special,
      }),
      Effect.provideService(McpSchema.McpServerClient, mcpClient),
      // A tool whose service is a stand-in here dies, and has shown nothing.
      Effect.exit,
      Effect.map((exit) =>
        Exit.isSuccess(exit) ? JSON.stringify(exit.value) : `died: ${String(exit.cause)}`,
      ),
    );
  return { server, callAs };
});

it.live("no tool shows an agent, or lets it change, anything of another profile", () =>
  Effect.gen(function* () {
    const root = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped({
      prefix: "weave-every-tool-",
    });
    yield* Effect.gen(function* () {
      yield* seed(root);
      const { server, callAs } = yield* toolCaller;
      let before = JSON.stringify(yield* stored);
      const problems: Array<string> = [];
      const shown = new Set<string>();
      /** Tools that only reached a stand-in, which says nothing about what they would have shown. */
      const unproven = new Map<string, string>();
      for (const { tool } of server.tools) {
        const properties = Object.keys(
          (tool.inputSchema as { properties?: Record<string, unknown> }).properties ?? {},
        );
        const across = Object.fromEntries(
          properties.flatMap((name) =>
            name in POINTS_ACROSS ? [[name, POINTS_ACROSS[name]]] : [],
          ),
        );
        // Every weave_ tool has a second name from before the rename.
        for (const extra of CALLS[tool.name.replace(/^t3_/, "weave_")] ?? [{}]) {
          let args = JSON.parse(JSON.stringify({ ...across, ...extra })) as Record<string, unknown>;
          let result = yield* callAs(caller, tool.name, args);
          // Some actions refuse ids they have no use for, and name them.
          const unused = [...result.matchAll(/does not take \\*"(\w+)/g)].map(([, name]) => name!);
          if (unused.length > 0) {
            args = Object.fromEntries(
              Object.entries(args).filter(([name]) => !unused.includes(name)),
            );
            result = yield* callAs(caller, tool.name, args);
          }
          const doubt = doubtOf(result);
          if (doubt !== undefined && !tool.name.startsWith("t3_") && !unproven.has(tool.name))
            unproven.set(tool.name, doubt);
          // What the caller typed itself may come back.
          const heard = result.replaceAll(JSON.stringify(args).slice(1, -1), "");
          if (heard.includes(SECRET) && !JSON.stringify(args).includes(SECRET))
            problems.push(`${tool.name} ${JSON.stringify(args)} shows ${heard.slice(0, 400)}`);
          if (JSON.stringify(yield* stored) !== before)
            problems.push(`${tool.name} ${JSON.stringify(args)} changed the other profile`);
          if (
            /Invalid param|Expected .* got|Missing key|does not take/i.test(result) &&
            Object.keys(across).length > 0
          )
            problems.push(`${tool.name} needs an entry in CALLS: ${result.slice(0, 300)}`);
          // The same call by an agent of that profile, to know that there was something to see.
          if ((yield* callAs(hidden, tool.name, args)).includes(SECRET)) shown.add(tool.name);
          before = JSON.stringify(yield* stored);
        }
      }
      assert.deepEqual(problems, []);
      const doubts = Object.groupBy([...unproven], ([, doubt]) => doubt);
      assert.deepEqual(
        Object.fromEntries(
          Object.entries(doubts).map(([doubt, tools]) => [
            doubt,
            tools!.map(([name]) => name).toSorted(),
          ]),
        ),
        UNPROVEN,
      );
      assert.deepEqual(
        [...shown].filter((name) => !name.startsWith("t3_")).toSorted(),
        SHOWS_ITS_OWNER,
      );
    }).pipe(Effect.provide(makeLayer(root)));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("tools for special callers show only what their own profile holds", () =>
  Effect.gen(function* () {
    const root = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped({
      prefix: "weave-special-tools-",
    });
    yield* Effect.gen(function* () {
      yield* seed(root);
      const { callAs } = yield* toolCaller;
      const sql = yield* SqlClient.SqlClient;

      // The check of a private comment, and the same check once it was moved away.
      const at = "2026-12-29T09:00:00.000Z";
      yield* sql`INSERT INTO orchestration_v2_projection_comments ${sql.insert({
        thread_id: hidden,
        comment_id: "C1",
        comment_number: 1,
        check_state: "running",
        updated_at: at,
        payload_json: JSON.stringify({
          id: "C1",
          threadId: hidden,
          anchor: {
            kind: "message",
            messageId: `said:${hidden}`,
            text: SECRET,
            start: 0,
            end: SECRET.length,
            prefix: "",
            suffix: "",
          },
          state: "open",
          check: { state: "running", forkThreadId: peer, ordinal: 0, updatedAt: at },
          note: null,
          revisedAt: null,
          createdAt: at,
          updatedAt: at,
        }),
      })}`;
      for (const check of [peer, caller])
        yield* sql`UPDATE orchestration_v2_projection_threads SET payload_json = json_set(
            payload_json, '$.lineage.parentThreadId', ${hidden},
            '$.lineage.comment', json('{"commentId":"C1"}'))
          WHERE thread_id = ${check}`;
      const read = (check: ThreadId) => callAs(check, "comment_read", { ids: ["C1"] });
      assert.include(yield* read(peer), SECRET);
      const moved = yield* read(caller);
      assert.notInclude(moved, SECRET);
      assert.include(moved, "The commented thread is out of reach.");

      // Threads that used an environment both profiles may work in.
      const xwingEnvironmentId = "0123456789abcdef";
      for (const thread_id of [hidden, caller])
        yield* sql`INSERT INTO orchestration_v2_projection_development_environment_usage
          ${sql.insert({
            thread_id,
            xwing_environment_id: xwingEnvironmentId,
            repository_source: "app",
            checkout_path: "/environments/1/app",
            environment_number: 1,
            environment_name: "app",
            first_selected_at: at,
            last_selected_at: at,
          })}`;
      const users = (threadId: ThreadId) =>
        callAs(threadId, "weave_xwing_environment_threads", { xwingEnvironmentId });
      const theirs = yield* users(peer);
      assert.include(theirs, SECRET);
      assert.notInclude(theirs, "Office thread");
      const ours = yield* users(caller);
      assert.include(ours, "Office thread");
      assert.notInclude(ours, SECRET);
      assert.notInclude(ours, hidden);

      // Only an agent at work plans, and no run is started here.
      yield* sql`UPDATE orchestration_v2_projection_runs SET status = 'running',
        payload_json = json_set(payload_json, '$.status', 'running') WHERE ordinal = 1`;
      const plan = (threadId: ThreadId) =>
        callAs(
          threadId,
          "weave_goal_plan",
          { goalId: hiddenGoal, phases: [{ kind: "implementation", name: "Build" }] },
          { goalPlans: true },
        );
      const planned = sql`SELECT payload_json FROM orchestration_group_projection
        WHERE group_id = ${hiddenGoal}`;
      const before = yield* planned;
      assert.include(yield* plan(caller), "no longer exists in this environment");
      assert.deepEqual(yield* planned, before);
      assert.include(yield* plan(hidden), '"isError":false');
      assert.notDeepEqual(yield* planned, before);
    }).pipe(Effect.provide(makeLayer(root)));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("a comment's next check hands its words to no fork that moved to another profile", () =>
  Effect.gen(function* () {
    const root = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped({
      prefix: "weave-moved-check-",
    });
    yield* Effect.gen(function* () {
      yield* seed(root);
      const sql = yield* SqlClient.SqlClient;
      const at = "2026-12-29T09:00:00.000Z";
      /** The comment of a private thread waits for a check in this fork; returns what that hears. */
      const check = Effect.fnUntraced(function* (commentId: string, fork: ThreadId) {
        yield* sql`INSERT INTO orchestration_v2_projection_comments ${sql.insert({
          thread_id: hidden,
          comment_id: commentId,
          comment_number: Number(commentId.slice(1)),
          check_state: "queued",
          updated_at: at,
          payload_json: JSON.stringify({
            id: commentId,
            threadId: hidden,
            anchor: {
              kind: "message",
              messageId: `said:${hidden}`,
              text: SECRET,
              start: 0,
              end: SECRET.length,
              prefix: "",
              suffix: "",
            },
            state: "open",
            check: {
              state: "queued",
              forkThreadId: fork,
              requested: true,
              ordinal: 0,
              updatedAt: at,
            },
            note: null,
            revisedAt: null,
            createdAt: at,
            updatedAt: at,
          }),
        })}`;
        yield* sql`INSERT INTO orchestration_v2_projection_comment_entries ${sql.insert({
          thread_id: hidden,
          comment_id: commentId,
          ordinal: 0,
          kind: "question",
          author_kind: "user",
          updated_at: at,
          payload_json: JSON.stringify({
            commentId,
            threadId: hidden,
            ordinal: 0,
            kind: "question",
            author: { kind: "user" },
            depth: "short",
            status: "complete",
            text: `Why ${SECRET}?`,
            createdAt: at,
            updatedAt: at,
          }),
        })}`;
        yield* (yield* CommentService.CommentService)
          .startChecks({ threadId: hidden })
          .pipe(actingFor({ threadId: hidden }));
        const heard = yield* sql<{ payload_json: string }>`
          SELECT payload_json FROM orchestration_v2_projection_messages WHERE thread_id = ${fork}`;
        return JSON.stringify(heard);
      });
      assert.include(yield* check("C1", peer), SECRET);
      assert.notInclude(yield* check("C2", caller), SECRET);
      const [tried] = yield* sql<{ check_state: string }>`SELECT check_state
        FROM orchestration_v2_projection_comments WHERE comment_id = 'C2'`;
      assert.notEqual(tried!.check_state, "queued", "it was the wall, not a missing slot");
    }).pipe(Effect.provide(makeLayer(root)));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("a refusal for the sake of another profile tells only that there is one", () =>
  Effect.gen(function* () {
    const root = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped({
      prefix: "weave-refusals-",
    });
    yield* Effect.gen(function* () {
      yield* seed(root);
      const { callAs } = yield* toolCaller;
      const sql = yield* SqlClient.SqlClient;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const projections = yield* ProjectionStoreV2;
      const projects = yield* ProjectStore.ProjectStoreV2;
      const { worktreesDir } = yield* ServerConfig.ServerConfig;
      const refusals: Array<string> = [];
      for (const [name, args] of [
        ["weave_project_delete", { projectId, force: true }],
        ["weave_project_update", { projectId, archived: true }],
        ["weave_project_update", { projectId, workspaceRoot: "/elsewhere" }],
        ["weave_project_update", { projectId, scripts: [] }],
        ["weave_project_update", { projectId, defaultModelSelection: null }],
        ["weave_project_update", { projectId, defaultThreadEnvMode: null }],
        ["weave_project_update", { projectId, autoPull: false }],
      ] as const) {
        const answer = yield* callAs(caller, name, args);
        assert.include(answer, PROJECT_USED_ELSEWHERE, name);
        refusals.push(answer);
      }

      // How the project shows is no refusal, and the user may change the rest.
      const renamed = yield* callAs(caller, "weave_project_update", {
        projectId,
        title: "Harbour",
      });
      assert.include(renamed, "Harbour");
      yield* (yield* ProjectService)
        .update({ commandId: CommandId.make("defaults"), projectId, autoPull: false })
        .pipe(actingFor(theUser));

      // The calendars are the first profile's until each can have its own.
      assert.include(yield* callAs(caller, "calendar_agenda", {}), "Office visit");
      const agenda = yield* callAs(hidden, "calendar_agenda", {});
      assert.include(agenda, "This thread's profile has no calendars.");
      assert.notInclude(agenda, "Office visit");

      // A question is tagged with no goal of another profile, and hears nothing of it.
      const { require } = yield* QuestionTargets.QuestionTargets;
      const refusedTag = yield* require(hiddenGoal).pipe(
        actingFor({ threadId: caller }),
        Effect.flip,
      );
      assert.equal(refusedTag.reason, "group-not-found");
      yield* require(hiddenGoal).pipe(actingFor({ threadId: hidden }));

      // The private thread works in this folder, and so does the caller at first.
      const shared = path.join(worktreesDir, "app", SECRET);
      const own = path.join(worktreesDir, "app", "own");
      for (const folder of [shared, own])
        yield* fileSystem.makeDirectory(folder, { recursive: true });
      yield* sql`UPDATE orchestration_v2_projection_threads
        SET payload_json = json_set(payload_json, '$.worktreePath', ${shared}, '$.branch', ${SECRET})
        WHERE thread_id = ${hidden}`;
      const removal = yield* (yield* DevelopmentEnvironments.DevelopmentEnvironments)
        .removeUnusedWorktree({ cwd: root, path: shared })
        .pipe(actingFor({ threadId: caller }), Effect.flip);
      assert.include(removal.message, "Another thread uses this worktree.");
      refusals.push(removal.message.replaceAll(shared, ""));
      const mayRestore = (worktreePath: string) =>
        isCheckpointRestoreIsolated(
          { id: caller, worktreePath },
          { cwd: worktreePath },
          { fileSystem, path, projections, projects },
        ).pipe(actingFor({ threadId: caller }));
      yield* sql`UPDATE orchestration_v2_projection_threads
        SET payload_json = json_set(payload_json, '$.worktreePath', ${own})
        WHERE thread_id IN (${caller}, ${peer})`;
      assert.isFalse(yield* mayRestore(shared));
      yield* sql`UPDATE orchestration_v2_projection_threads
        SET payload_json = json_set(payload_json, '$.worktreePath', ${shared})
        WHERE thread_id = ${peer}`;
      assert.isTrue(yield* mayRestore(own), "threads of another profile elsewhere are no obstacle");
      for (const refusal of refusals)
        for (const told of [SECRET, hidden, peer, "Garden", "personal", "Personal", "profile"])
          assert.notInclude(refusal, told);

      // The user may still delete it, with the threads of both.
      const deletion = { commandId: CommandId.make("delete-project"), projectId, force: true };
      yield* (yield* ProjectService).delete(deletion).pipe(actingFor(theUser));
      assert.lengthOf((yield* projections.getShellSnapshot().pipe(actingFor(theUser))).threads, 0);
    }).pipe(Effect.provide(makeLayer(root)));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("alerts, labels, approvals and kept posts stay in their profile", () =>
  Effect.gen(function* () {
    const root = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped({
      prefix: "weave-incidents-",
    });
    yield* Effect.gen(function* () {
      yield* seed(root);
      const { callAs } = yield* toolCaller;
      const sql = yield* SqlClient.SqlClient;
      const notifications = yield* NotificationService.NotificationService;

      // An urgent alert opens an incident with its own copy of the text.
      const alert = { importance: "urgent", dedupeKey: "boiler" };
      yield* callAs(hidden, "weave_notify", { ...alert, title: SECRET, body: SECRET });
      const [incident] = yield* sql<{ channel_sequence: number }>`SELECT * FROM incidents`;
      const step = { channelId: ALERTS_ID, postId: incident!.channel_sequence };
      const asAgent = (threadId: ThreadId) =>
        Effect.map(notifications.listChannels().pipe(actingFor({ threadId })), (channels) =>
          JSON.stringify(channels),
        );
      assert.notInclude(yield* asAgent(caller), SECRET);
      assert.include(yield* asAgent(peer), SECRET);
      const refused = yield* callAs(caller, "weave_alert_update", { ...step, takeOn: true });
      const missing = yield* callAs(caller, "weave_alert_update", {
        ...step,
        postId: 999,
        takeOn: true,
      });
      assert.equal(refused, missing, "a hidden incident answers like none");
      assert.include(yield* callAs(peer, "weave_alert_update", { ...step, takeOn: true }), SECRET);

      // The agent on it still works, also where another one may not see its thread.
      yield* sql`UPDATE incidents SET worker_thread_id = ${caller}`;
      yield* sql`UPDATE orchestration_v2_projection_runs SET status = 'running',
        payload_json = json_set(payload_json, '$.status', 'running') WHERE thread_id = ${caller}`;
      const taken = yield* callAs(peer, "weave_alert_update", { ...step, takeOn: true });
      assert.include(taken, "Another agent is on this alert and still working.");

      // A sender that moved brings the new words into its new profile, also while they are quiet.
      const move = (home: string | null) => sql`UPDATE orchestration_v2_projection_threads
        SET payload_json = CASE WHEN ${home} IS NULL THEN json_remove(payload_json, '$.homeProfileId')
          ELSE json_set(payload_json, '$.homeProfileId', ${home}) END WHERE thread_id = ${hidden}`;
      yield* move(null);
      yield* callAs(hidden, "weave_notify", { ...alert, title: "Harbour closed", body: "Office" });
      assert.notInclude(yield* asAgent(peer), "Harbour closed");
      assert.include(yield* asAgent(caller), "Harbour closed");
      yield* move("personal");

      // Labels are words of the threads that have them.
      const label = (threadId: ThreadId, more: object) =>
        callAs(threadId, "weave_thread_update", { action: "add_label", threadId, ...more });
      yield* label(hidden, { label: SECRET, newLabel: true });
      const [own, theirs] = [
        yield* label(caller, { label: "tides" }),
        yield* label(peer, { label: "tides" }),
      ];
      assert.include(own, "There are no labels so far.");
      assert.notInclude(own, SECRET);
      assert.include(theirs, SECRET);

      // More approvals than one page: neither rows nor a cursor tell of them.
      const at = (n: number) => `2026-12-01T10:${String(n).padStart(2, "0")}:00.000Z`;
      for (let n = 0; n < 55; n += 1)
        yield* sql`INSERT INTO orchestration_v2_projection_runtime_requests ${sql.insert({
          runtime_request_id: `approval:${n}`,
          thread_id: hidden,
          node_id: `node:approval:${n}`,
          provider_turn_id: null,
          kind: "command",
          status: "resolved",
          created_at: at(n),
          resolved_at: at(n),
          payload_json: JSON.stringify({ decision: "accept" }),
        })}`;
      const approvals = (threadId: ThreadId) =>
        callAs(threadId, "weave_approval_list", { allThreads: true });
      const listed = yield* approvals(caller);
      assert.include(listed, "nextCursor");
      assert.notInclude(listed, "approval:");
      assert.include(yield* approvals(peer), "approval:");

      // What a script keeps goes only to a channel of its automation's profile.
      yield* callAs(caller, "weave_channel_post", {
        name: "office-feed",
        title: "Hello",
        body: "B",
      });
      const [office] = yield* sql<{
        id: string;
      }>`SELECT id FROM channels WHERE slug = 'office-feed'`;
      const kept = { taskId: ScheduledTaskId.make(hiddenTask), title: "T", body: SECRET };
      const keep = (channelId: string) =>
        notifications.keepPost({ ...kept, channelId, scriptName: "tide-table" });
      assert.equal((yield* Effect.flip(keep(office!.id))).reason, "channel-not-found");
      assert.isTrue(yield* keep(hiddenChannel));
      const [stored] = yield* sql<{ home: string }>`
        SELECT author_profile_id AS home FROM notifications WHERE kept_by = ${hiddenTask}`;
      assert.equal(stored!.home, "personal");
    }).pipe(Effect.provide(makeLayer(root)));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("a tool answers without a thread that leaves while it reads", () =>
  Effect.gen(function* () {
    const root = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped({
      prefix: "weave-moving-tool-",
    });
    yield* Effect.gen(function* () {
      yield* seed(root);
      const { callAs } = yield* toolCaller;
      const sql = yield* SqlClient.SqlClient;
      const home = (homeProfileId: string | null) => sql`
        UPDATE orchestration_v2_projection_threads
        SET payload_json = json_set(payload_json, '$.homeProfileId', ${homeProfileId})
        WHERE thread_id = ${hidden}`;
      // Its own fiber, since a move inside the tool's read would run on a read-only connection.
      const leaves = yield* Queue.unbounded<Deferred.Deferred<void, SqlError.SqlError>>();
      yield* Queue.take(leaves).pipe(
        Effect.flatMap((left) =>
          home(null).pipe(
            Effect.asVoid,
            Effect.exit,
            Effect.flatMap((exit) => Deferred.done(left, exit)),
          ),
        ),
        Effect.forever,
        Effect.forkScoped,
      );
      for (const [name, args] of [
        ["weave_thread_read", { threadId: hidden, view: "messages" }],
        ["weave_thread_search", { query: "lighthouse" }],
        ["weave_thread_list", {}],
        ["thread_record_preview", {}],
        // It reads in some calls and writes in others.
        ["weave_queue", { threadId: hidden, action: "list" }],
      ] as const) {
        assert.include(yield* callAs(peer, name, args), SECRET, `${name} shows it before`);
        for (let nth = 1, reached = true; reached; nth += 1) {
          let seen = 0;
          const left = yield* Deferred.make<void, SqlError.SqlError>();
          const step: Statement.Transformer = (statement) =>
            Effect.gen(function* () {
              const inside = yield* Effect.serviceOption(sql.transactionService);
              if (Option.isNone(inside) && ++seen === nth) {
                yield* Queue.offer(leaves, left);
                yield* Deferred.await(left).pipe(Effect.orDie);
              }
              return statement;
            });
          const answer = yield* callAs(peer, name, args).pipe(
            Effect.provideService(Statement.CurrentTransformer, step),
          );
          reached = seen >= nth;
          if (reached) {
            yield* Deferred.await(left);
            assert.notInclude(answer, SECRET, `${name}, statement ${nth}`);
            assert.notInclude(answer, "internal server error", `${name}, statement ${nth}`);
          }
          yield* home("personal");
        }
      }
    }).pipe(Effect.provide(makeLayer(root)));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
