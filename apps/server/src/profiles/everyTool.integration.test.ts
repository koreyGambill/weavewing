import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { CommandId, ScheduledTaskId, ThreadId } from "@weave/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";
import * as Statement from "effect/sql/Statement";
import { McpSchema, McpServer } from "effect/ai";
import { actingFor, theUser } from "./callerHome.ts";
import * as ServerConfig from "../config.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as ScheduledTasks from "../scheduledTasks/ScheduledTaskService.ts";
import * as NotificationService from "../notifications/NotificationService.ts";
import { ALERTS_ID } from "./channels.ts";
import * as QuestionTargets from "../orchestration-v2/groups/QuestionTargets.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as CommentService from "../comments/CommentService.ts";
import * as DevelopmentEnvironments from "../developmentEnvironments/DevelopmentEnvironments.ts";
import * as ServerSettings from "../serverSettings.ts";
import { ProjectService, PROJECT_USED_ELSEWHERE } from "../project/ProjectService.ts";
import { isCheckpointRestoreIsolated } from "../orchestration-v2/CheckpointRestoreSafety.ts";
import { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import {
  arc,
  caller,
  environmentId,
  fresh,
  heldByThreads,
  hidden,
  hiddenArc,
  hiddenChannel,
  hiddenGoal,
  hiddenOverride,
  hiddenTask,
  instanceId,
  makeLayer,
  peer,
  projectId,
  SECRET,
  seed,
} from "./twoProfiles.testkit.ts";

// Every tool an agent can call, over real services and a database that holds two profiles. A new
// tool is called too, with ids of the other profile wherever its input names a thread or goal.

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

const hiddenRun = `run:thread:${encodeURIComponent(hidden)}:ordinal:1`;

/** Whoever names one of these from outside is refused. A tab id counts only within its thread. */
const HIDDEN_IDS = [
  hidden,
  hiddenArc,
  hiddenChannel,
  hiddenGoal,
  hiddenOverride,
  hiddenRun,
  hiddenTask,
];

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
  link_pull_request: [{ url: "https://github.com/example/app/pull/2" }],
  watch_pull_request: [{ url: "https://github.com/example/app/pull/2" }],
  unwatch_pull_request: [{ url: "https://github.com/example/app/pull/2" }],
  unlink_pull_request: [{ url: "https://github.com/example/app/pull/2" }],
  read_pull_request_guide: [{ url: "https://github.com/example/app/pull/2" }],
  decision_record: [{ text: "T" }],
  weave_theme_set: [{ appearance: "dark" }],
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
  answer_give: [{ id: "A1", answer: "Taken over" }],
  design_ask: [
    {
      choices: [
        {
          prompt: "P",
          options: [
            { id: "a", title: "A", mock: "<p>A</p>" },
            { id: "b", title: "B", mock: "<p>B</p>" },
          ],
        },
      ],
    },
    {
      choices: [
        {
          prompt: "P",
          targetGroupId: hiddenGoal,
          options: [
            { id: "a", title: "A", mock: "<p>A</p>" },
            { id: "b", title: "B", mock: "<p>B</p>" },
          ],
        },
      ],
    },
  ],
  delegate_task: [
    { task: "Look around", target: { provider: "codex", model: "gpt-5" } },
    { goalId: undefined, task: "Look around" },
    { goalId: undefined, task: "Look around", context: { threadId: hidden } },
    { goalId: undefined, task: "Look around", context: { threadId: hidden, runId: hiddenRun } },
    { goalId: undefined, task: "Look around", context: { runId: hiddenRun } },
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
  comment_post: [{ target: { type: "head" }, path: "a.ts", start: 1, end: 1, text: "T" }],
  context_rewind: [{ summary: "S", tool_calls: 1 }],
  context_rewind_turn: [{ summary: "S" }],
  create_threads: [{ threads: [{ prompt: "Go", title: "T" }] }],
  flag_for_user: [
    { reason: "R", passage: "P", targetGroupId: hiddenGoal },
    { reason: "R", messageId: `said:${hidden}` },
  ],
  html_render: [{ html: "<p>Hi</p>", title: "T", height: 200 }],
  question_ask: [{ questions: [{ prompt: "P", targetGroupId: hiddenGoal }] }],
  question_update: [
    { id: "Q1", state: "withdrawn" },
    { id: "Q1", targetGroupId: hiddenGoal },
  ],
  request_secret: [{ label: "L", reason: "R", timeoutMs: 1000 }],
  respond_monitoring_advisory: [{ findingId: "finding", responseId: "R", text: "T" }],
  send_to_user: [{ message: "Hi" }],
  set_wake: [{ prompt: "P", when: { type: "thread_finished", threadId: hidden } }],
  terminal_read: [{ terminalId: "terminal" }],
  terminal_send: [{ terminalId: "terminal", text: "T" }],
  thread_record_add: [{ entry: { kind: "decision", label: "L", text: "T", appliesTo: "A" } }],
  thread_record_revise: [
    {
      id: hiddenOverride,
      expectedRevision: 1,
      entry: { kind: "decision", label: "L", text: "T", appliesTo: "A" },
    },
  ],
  thread_record_retire: [{ id: hiddenOverride, expectedRevision: 1 }],
  weave_attachment_discard: [{ attachmentId: "a" }],
  weave_attachment_prepare_upload: [
    { upload: { type: "file", name: "a.txt", mimeType: "text/plain", sizeBytes: 1 } },
  ],
  weave_background_wait: [{ taskIds: ["task"] }],
  weave_environment_unlink: [{ environmentId: "environment:laptop" }],
  weave_preview_close: [{ tabId: "tab_hidden" }],
  weave_project_clone: [
    { remoteUrl: "https://github.com/example/app.git", destinationPath: "/projects/app" },
  ],
  weave_project_create: [{ title: "Another", workspaceRoot: "/projects/another" }],
  weave_thread_launch: [{ projectId, title: "T", message: "Go" }],
  weave_worktree_handoff: [{ branch: "b" }],
  weave_xwing_environment_pull: [{ source: "environment:laptop", xwingEnvironment: "1" }],
  weave_xwing_environment_threads: [{ xwingEnvironmentId: "0123456789abcdef" }],
  write_pull_request_guides: [{ pullRequests: [{ url: "https://github.com/example/app/pull/1" }] }],
  preview_act: [{ action: "click", tabId: "tab_hidden", selector: "a" }],
  preview_dialog: [{ tabId: "tab_hidden", accept: true }],
  preview_evaluate: [{ tabId: "tab_hidden", expression: "1" }],
  preview_navigate: [{ tabId: "tab_hidden", url: "http://localhost:3000" }],
  preview_resize: [{ tabId: "tab_hidden", mode: "fill" }],
  preview_set_appearance: [{ tabId: "tab_hidden", colorScheme: "dark" }],
  preview_wait_for: [{ tabId: "tab_hidden", text: "T" }],
};

/** Why a call says nothing about what the tool would have shown. */
const doubtOf = (result: string) =>
  /Tool '\w+' not found/.test(result)
    ? "not offered to this caller"
    : /InvalidParams/.test(result)
      ? "called without valid arguments"
      : /Internal error|internal server error/.test(result)
        ? "a service behind it is a stand-in"
        : /parent_not_active/.test(result)
          ? "its thread no longer runs"
          : undefined;

/**
 * Offered to special callers only, and called by the next test. All others answered both profiles
 * here. Only those in `SHOWS_ITS_OWNER` had something private that they could have shown.
 * `html_preview` needs a browser, so it is called without a page.
 */
const NOT_OFFERED = [
  "comment_answer",
  "comment_read",
  "enable_mcp_server",
  "report_goal_look",
  "weave_channel_alert",
  "weave_goal_plan",
  "weave_thread_handoff_check",
  "weave_thread_handoff_receive",
  "weave_xwing_environment_capture",
];

/**
 * Refused another profile's thread before their stand-in: context records, a checkout's branches
 * and a pull request on GitHub.
 */
const REACHES_A_STAND_IN = ["watch_pull_request", "weave_context_read", "weave_worktree_list"];

/** The tools that showed the private item to an agent of its own profile, and to no other. */
const SHOWS_ITS_OWNER = [
  "device_open",
  "device_screenshot",
  "list_read",
  "list_scheduled_tasks",
  "preview_dialog",
  "preview_evaluate",
  "preview_navigate",
  "preview_open",
  "preview_snapshot",
  "preview_status",
  "schedule_task",
  "terminal_list",
  "terminal_read",
  "thread_brief_read",
  "thread_record_preview",
  "thread_record_read",
  "weave_channel_answer",
  "weave_channel_read",
  "weave_group_list",
  "weave_preview_list",
  "weave_thread_list",
  "weave_thread_read",
  "weave_thread_search",
];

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
    // A thread that an agent starts belongs to its own profile.
    threads: yield* sql`SELECT thread_id FROM orchestration_v2_projection_threads
      WHERE json_extract(payload_json, '$.homeProfileId') = 'personal' ORDER BY thread_id`,
  };
});

/** How many threads the first profile has. */
const officeThreads = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ readonly n: number }>`SELECT COUNT(*) AS n
    FROM orchestration_v2_projection_threads
    WHERE json_extract(payload_json, '$.homeProfileId') IS NULL`;
  return row!.n;
});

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
    const standIns = heldByThreads();
    yield* Effect.gen(function* () {
      yield* seed(root);
      const { server, callAs } = yield* toolCaller;
      let before = JSON.stringify(yield* stored);
      const problems: Array<string> = [];
      const shown = new Set<string>();
      const notOffered = new Set<string>();
      // Readers go first and deletions last, so that everyone still finds the private items.
      const turn = ({ tool }: (typeof server.tools)[number]) =>
        tool.annotations?.readOnlyHint === true
          ? 0
          : tool.name.includes("_delete") || tool.name.startsWith("delete")
            ? 2
            : 1;
      for (const { tool } of server.tools.toSorted((a, b) => turn(a) - turn(b))) {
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
          standIns.askedFor.clear();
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
          if (doubt === "not offered to this caller") notOffered.add(tool.name);
          else if (doubt !== undefined)
            problems.push(`${tool.name} ${JSON.stringify(args)} proves nothing: ${doubt}`);
          for (const threadId of standIns.askedFor)
            if (threadId !== caller)
              problems.push(`${tool.name} ${JSON.stringify(args)} reached into ${threadId}`);
          if (
            result.includes('"isError":false') &&
            // Asked for the arcs of a lead it cannot see, it lists none.
            !/^(weave|t3)_group_list$/.test(tool.name) &&
            HIDDEN_IDS.some((id) => JSON.stringify(args).includes(id))
          )
            problems.push(`${tool.name} ${JSON.stringify(args)} takes an id of the other profile`);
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
          const inOffice = yield* officeThreads;
          const own = yield* callAs(hidden, tool.name, args);
          if ((yield* officeThreads) !== inOffice)
            problems.push(`${tool.name} ${JSON.stringify(args)} started a thread elsewhere`);
          if (own.includes(SECRET)) shown.add(tool.name);
          if (
            doubt === undefined &&
            !REACHES_A_STAND_IN.includes(tool.name.replace(/^t3_/, "weave_")) &&
            doubtOf(own) === "a service behind it is a stand-in"
          )
            problems.push(`${tool.name} ${JSON.stringify(args)} fails for its owner: ${own}`);
          before = JSON.stringify(yield* stored);
        }
      }
      assert.deepEqual(problems, []);
      assert.deepEqual(
        [...notOffered].filter((name) => !name.startsWith("t3_")).toSorted(),
        NOT_OFFERED,
      );
      assert.deepEqual(
        [...shown].filter((name) => !name.startsWith("t3_")).toSorted(),
        SHOWS_ITS_OWNER,
      );
    }).pipe(Effect.provide(makeLayer(root, standIns)));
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
      const settings = yield* ServerSettings.ServerSettingsService;
      const servers = Effect.map(
        settings.getSettings,
        ({ projectSettingsOverrides }) => projectSettingsOverrides[projectId]?.mcpServers,
      );
      for (const threadId of [caller, hidden]) {
        const answer = yield* callAs(threadId, "weave_environment_preferences_update", {
          mcp: { name: "tracker", server: null },
        });
        assert.include(answer, PROJECT_USED_ELSEWHERE);
        refusals.push(answer);
      }
      assert.isUndefined(yield* servers);

      // What holds for the whole computer is not for the agents of another profile.
      for (const [name, args] of [
        ["weave_environment_preferences_update", { newWorktreesStartFromOrigin: true }],
        ["weave_environment_unlink", { environmentId: "environment:laptop" }],
        ["weave_theme_set", { appearance: "dark" }],
        ["weave_environment_link", {}],
      ] as const) {
        const refused = yield* callAs(hidden, name, args);
        assert.include(refused, "ask the user to change it in Settings", name);
        refusals.push(refused);
        assert.include(yield* callAs(caller, name, args), '"isError":false', name);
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

      // An agent switches no automation of another profile on or off, not even before it is refused.
      const switches = sql`SELECT disabled_thread_ids_json FROM scheduled_tasks`;
      const untouched = yield* switches;
      yield* (yield* ScheduledTasks.ScheduledTaskService)
        .setThreadEnabled({
          id: ScheduledTaskId.make(hiddenTask),
          threadId: hidden,
          enabled: false,
        })
        .pipe(actingFor({ threadId: caller }), Effect.flip);
      assert.deepEqual(yield* switches, untouched);

      // A command line that names a thread nobody finds is not taken for the first profile's.
      const stray = yield* callAs(
        caller,
        "weave_environment_unlink",
        { environmentId: "environment:laptop" },
        {
          thread: undefined,
          client: {
            label: "weave",
            sessionId: "cli",
            access: "full-access",
            postingIdentity: McpInvocationContext.localCliIdentity("thread:gone"),
          } as never,
        },
      );
      assert.include(stray, "The calling thread was not found.");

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

      // A command line names its thread, and its key means only the alerts of that profile.
      const raises = (threadId: ThreadId, title: string, resolved = false, dedupeKey = "pump") =>
        callAs(
          threadId,
          "weave_channel_alert",
          {
            title,
            dedupeKey,
            importance: "urgent",
            ...(resolved ? { resolved } : {}),
          },
          {
            thread: undefined,
            client: {
              label: "weave",
              sessionId: "cli",
              postingIdentity: McpInvocationContext.localCliIdentity(threadId),
            } as never,
          },
        );
      yield* raises(hidden, `Pump of ${SECRET}`);
      assert.notInclude(yield* raises(caller, "Office pump"), SECRET);
      assert.notInclude(yield* asAgent(caller), SECRET);
      assert.include(yield* asAgent(peer), `Pump of ${SECRET}`);
      yield* raises(caller, "Office pump again", true);
      const pumps = yield* sql<{ home: string | null; ended_at: string | null }>`
        SELECT author_profile_id AS home, ended_at FROM incidents
          WHERE incident_key LIKE '%pump' ORDER BY ended_at IS NOT NULL`;
      assert.deepEqual(
        pumps.map(({ home, ended_at }) => [home, ended_at === null]),
        [
          ["personal", true],
          [null, false],
        ],
      );

      // Nor does a key of two lines, which spells the other profile's, reach its alert.
      const crafted = "personal\npump";
      assert.notInclude(yield* raises(caller, "Office over", true, crafted), SECRET);
      yield* raises(caller, "Office again", false, crafted);
      assert.include(yield* asAgent(peer), `Pump of ${SECRET}`);
      assert.notInclude(yield* asAgent(peer), "Office again");
      assert.include(yield* raises(caller, "Office done", true, crafted), "Office again");

      // Many open alerts of one profile keep none of another's from being one.
      for (let n = 0; n < 11; n += 1) yield* raises(caller, `Office ${n}`, false, `office-${n}`);
      yield* raises(hidden, `Tank of ${SECRET}`, false, "tank");
      const open = (key: string) => sql`SELECT 1 FROM incidents
        WHERE incident_key LIKE ${`%${key}`} AND ended_at IS NULL`;
      assert.lengthOf(yield* open("office-10"), 0, "the limit still holds in one profile");
      assert.lengthOf(yield* open("tank"), 1);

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
      const at = "2026-12-29T09:00:00.000Z";
      const approve = sql`INSERT INTO orchestration_v2_projection_runtime_requests ${sql.insert({
        runtime_request_id: `approval:${SECRET}`,
        thread_id: hidden,
        node_id: "node:approval",
        provider_turn_id: null,
        kind: "command",
        status: "resolved",
        created_at: at,
        resolved_at: at,
        payload_json: JSON.stringify({ decision: "accept" }),
      })}`;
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
        ["weave_approval_list", { allThreads: true }],
      ] as const) {
        if (name === "weave_approval_list") yield* approve;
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
