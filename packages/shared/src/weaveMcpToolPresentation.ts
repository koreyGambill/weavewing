export type WeaveMcpToolLogo = "weave";

export interface WeaveMcpToolPresentation {
  readonly displayName: string;
  readonly logo: WeaveMcpToolLogo;
}

export type WeaveMcpToolSummaryAction =
  | "capabilities"
  | "delegate"
  | "task-status"
  | "task-cancel"
  | "schedule-run"
  | "schedule-create"
  | "schedule-list"
  | "schedule-update"
  | "schedule-delete"
  | "thread-create"
  | "thread-list"
  | "thread-read"
  | "thread-send"
  | "thread-wait"
  | "thread-interrupt"
  | "workflow-stop"
  | "background-wait"
  | "thread-configuration"
  | "thread-configure"
  | "thread-fork"
  | "thread-merge"
  | "thread-search"
  | "thread-transfers"
  | "thread-organize"
  | "thread-update"
  | "queue-list"
  | "queue-read"
  | "queue-edit"
  | "queue-cancel"
  | "queue-reorder"
  | "queue-steer"
  | "question-list"
  | "question-read"
  | "question-respond"
  | "thread-question-ask"
  | "thread-question-list"
  | "thread-question-update"
  | "secret-request"
  | "worktree-handoff"
  | "worktree-list"
  | "worktree-status"
  | "project-list"
  | "project-read"
  | "project-create"
  | "project-update"
  | "project-delete"
  | "project-clone"
  | "environment-read"
  | "environment-links"
  | "environment-link"
  | "environment-unlink"
  | "environment-update"
  | "theme-read"
  | "theme-set"
  | "attachment-prepare"
  | "attachment-discard"
  | "attachment-send"
  | "link-pr"
  | "unlink-pr"
  | "list-prs"
  | "watch-pr"
  | "unwatch-pr"
  | "write-pr-guides"
  | "read-pr-guide"
  | "browser"
  | "device"
  | "terminal"
  | "html-preview"
  | "html-render"
  | "send-to-user";

export interface WeaveMcpToolDefinition {
  readonly displayName: string;
  readonly labels: readonly [action: string, running: string, completed: string, detail: string];
  readonly icon: "weave" | "browser" | "device" | "pull-request";
  readonly summaryAction: WeaveMcpToolSummaryAction;
}

function tool(
  labels: WeaveMcpToolDefinition["labels"],
  summaryAction: WeaveMcpToolSummaryAction,
  icon: WeaveMcpToolDefinition["icon"] = "weave",
  displayName = `${labels[0]} ${labels[3]}`,
): WeaveMcpToolDefinition {
  return { displayName, labels, icon, summaryAction };
}

// Codex registers "weave-direct" for Weave tools kept out of Code Mode. The t3 names are the
// server's names before the Weave rename; stored activity still carries them.
const WEAVE_MCP_SERVER_ALIASES = new Set([
  "weave",
  "weave-direct",
  "weave_direct",
  "t3-code",
  "t3_code",
  "t3code",
  "t3-code-direct",
  "t3_code_direct",
]);

/** A tool's current name for its name before the Weave rename (`t3_*`). */
const canonicalToolName = (name: string) =>
  name.startsWith("t3_") ? `weave_${name.slice("t3_".length)}` : name;

const WEAVE_MCP_TOOLS: Readonly<Record<string, WeaveMcpToolDefinition>> = {
  link_pull_request: tool(
    ["Link", "Linking", "Linked", "a pull request"],
    "link-pr",
    "pull-request",
  ),
  link_pull_requests: tool(
    ["Link", "Linking", "Linked", "pull requests"],
    "link-pr",
    "pull-request",
  ),
  unlink_pull_request: tool(
    ["Unlink", "Unlinking", "Unlinked", "a pull request"],
    "unlink-pr",
    "pull-request",
  ),
  unlink_pull_requests: tool(
    ["Unlink", "Unlinking", "Unlinked", "pull requests by state"],
    "unlink-pr",
    "pull-request",
  ),
  list_thread_pull_requests: tool(
    ["Check", "Checking", "Checked", "linked pull requests"],
    "list-prs",
    "pull-request",
  ),
  watch_pull_request: tool(
    ["Watch", "Watching", "Watching", "a pull request"],
    "watch-pr",
    "pull-request",
  ),
  unwatch_pull_request: tool(
    ["Stop watching", "Unwatching", "Stopped watching", "a pull request"],
    "unwatch-pr",
    "pull-request",
  ),
  write_pull_request_guides: tool(
    ["Write", "Writing", "Started writing", "review guides"],
    "write-pr-guides",
    "pull-request",
  ),
  read_pull_request_guide: tool(
    ["Read", "Reading", "Read", "a review guide"],
    "read-pr-guide",
    "pull-request",
  ),
  orchestrator_capabilities: tool(
    ["Get", "Getting", "Got", "orchestration capabilities"],
    "capabilities",
  ),
  delegate_task: tool(["Delegate", "Delegating", "Delegated", "a child task"], "delegate"),
  task_status: tool(["Get", "Getting", "Got", "delegated task status"], "task-status"),
  task_cancel: tool(
    ["Cancel", "Canceling", "Requested cancellation of", "a delegated task"],
    "task-cancel",
  ),
  schedule_task: tool(["Schedule", "Scheduling", "Scheduled", "a task"], "schedule-create"),
  list_scheduled_tasks: tool(["List", "Listing", "Listed", "automations"], "schedule-list"),
  update_scheduled_task: tool(
    ["Update", "Updating", "Updated", "an automation"],
    "schedule-update",
  ),
  delete_scheduled_task: tool(
    ["Delete", "Deleting", "Requested deletion of", "an automation"],
    "schedule-delete",
  ),
  set_wake: tool(["Set", "Setting", "Set", "a wake"], "schedule-create"),
  cancel_wake: tool(["Cancel", "Canceling", "Canceled", "a wake"], "schedule-delete"),
  request_secret: tool(["Ask for", "Asking for", "Asked for", "a secret"], "secret-request"),
  create_threads: tool(["Create", "Creating", "Created", "Weave threads"], "thread-create"),
  weave_thread_start: tool(["Start", "Starting", "Started", "a Weave thread"], "thread-create"),
  weave_thread_list: tool(["List", "Listing", "Listed", "Weave threads"], "thread-list"),
  weave_thread_read: tool(["Read", "Reading", "Read", "a Weave thread"], "thread-read"),
  weave_thread_send: tool(["Send", "Sending", "Sent", "to a Weave thread"], "thread-send"),
  weave_thread_wait: tool(["Wait", "Waiting", "Waited", "for a Weave thread"], "thread-wait"),
  weave_workflow_stop: tool(
    ["Stop", "Stopping", "Requested a stop for", "a workflow"],
    "workflow-stop",
  ),
  weave_background_wait: tool(
    ["Update", "Updating", "Updated", "background waits"],
    "background-wait",
  ),
  weave_thread_interrupt: tool(
    ["Interrupt", "Interrupting", "Requested an interrupt of", "a Weave thread"],
    "thread-interrupt",
  ),
  weave_worktree_handoff: tool(
    ["Hand off", "Handing off", "Handed off", "thread to a new checkout"],
    "worktree-handoff",
  ),
  weave_worktree_status: tool(
    ["Get", "Getting", "Got", "thread worktree status"],
    "worktree-status",
  ),
  preview_status: tool(["Get", "Getting", "Got", "preview browser status"], "browser", "browser"),
  preview_open: tool(
    ["Open", "Opening", "Opened", "a page in the preview browser"],
    "browser",
    "browser",
  ),
  preview_navigate: tool(
    ["Navigate", "Navigating", "Navigated", "the preview browser"],
    "browser",
    "browser",
  ),
  preview_dialog: tool(
    ["Respond", "Responding", "Responded", "to a preview browser dialog"],
    "browser",
    "browser",
  ),
  preview_snapshot: tool(
    ["Take a snapshot of", "Taking a snapshot of", "Took a snapshot of", "the preview page"],
    "browser",
    "browser",
    "Snapshot the preview page",
  ),
  preview_act: tool(["Use", "Using", "Used", "the preview browser"], "browser", "browser"),
  preview_click: tool(
    ["Click", "Clicking", "Clicked", "in the preview browser"],
    "browser",
    "browser",
  ),
  preview_press: tool(
    ["Press", "Pressing", "Pressed", "a key in the preview browser"],
    "browser",
    "browser",
  ),
  preview_type: tool(["Type", "Typing", "Typed", "in the preview browser"], "browser", "browser"),
  preview_hover: tool(
    ["Hover", "Hovering", "Hovered", "in the preview browser"],
    "browser",
    "browser",
  ),
  preview_select: tool(
    ["Choose", "Choosing", "Chose", "an option in the preview browser"],
    "browser",
    "browser",
  ),
  preview_drag: tool(
    ["Drag", "Dragging", "Dragged", "in the preview browser"],
    "browser",
    "browser",
  ),
  preview_upload: tool(
    ["Upload", "Uploading", "Uploaded", "files to the preview browser"],
    "browser",
    "browser",
  ),
  preview_scroll: tool(
    ["Scroll", "Scrolling", "Scrolled", "the preview browser"],
    "browser",
    "browser",
  ),
  preview_resize: tool(
    ["Resize", "Resizing", "Resized", "the preview browser"],
    "browser",
    "browser",
  ),
  preview_evaluate: tool(
    ["Evaluate", "Evaluating", "Evaluated", "script in the preview browser"],
    "browser",
    "browser",
  ),
  preview_wait_for: tool(
    ["Wait", "Waiting", "Waited", "for the preview page"],
    "browser",
    "browser",
  ),
  preview_set_appearance: tool(
    ["Set", "Setting", "Set", "preview browser appearance"],
    "browser",
    "browser",
  ),
  preview_recording_start: tool(
    ["Start", "Starting", "Started", "recording the preview browser"],
    "browser",
    "browser",
  ),
  preview_recording_stop: tool(
    ["Stop", "Stopping", "Stopped", "recording the preview browser"],
    "browser",
    "browser",
  ),
  device_list: tool(["List", "Listing", "Listed", "simulators and emulators"], "device", "device"),
  device_open: tool(
    ["Open", "Opening", "Opened", "a device in the Device panel"],
    "device",
    "device",
  ),
  device_screenshot: tool(
    ["Take a screenshot of", "Taking a screenshot of", "Took a screenshot of", "the device"],
    "device",
    "device",
  ),
  device_close: tool(["Close", "Closing", "Closed", "a device"], "device", "device"),
  run_scheduled_task_now: tool(
    ["Run", "Running", "Requested a run of", "an automation"],
    "schedule-run",
  ),
  weave_queue: tool(["Manage", "Managing", "Managed", "queued messages"], "queue-edit"),
  weave_approval_list: tool(["List", "Listing", "Listed", "answered approvals"], "thread-search"),
  weave_pending_request: tool(
    ["Handle", "Handling", "Handled", "pending questions"],
    "question-respond",
  ),
  weave_queue_list: tool(["List", "Listing", "Listed", "queued messages"], "queue-list"),
  weave_queue_read: tool(["Read", "Reading", "Read", "a queued message"], "queue-read"),
  weave_queue_edit: tool(["Edit", "Editing", "Edited", "a queued message"], "queue-edit"),
  weave_queue_cancel: tool(
    ["Cancel", "Canceling", "Requested cancellation of", "a queued run"],
    "queue-cancel",
  ),
  weave_queue_reorder: tool(
    ["Reorder", "Reordering", "Reordered", "a queued run"],
    "queue-reorder",
  ),
  weave_queue_promote_to_steer: tool(
    ["Steer with", "Steering with", "Requested steering with", "a queued message"],
    "queue-steer",
  ),
  weave_pending_request_list: tool(
    ["List", "Listing", "Listed", "pending questions"],
    "question-list",
  ),
  weave_pending_request_read: tool(
    ["Read", "Reading", "Read", "pending questions"],
    "question-read",
  ),
  weave_pending_request_respond: tool(
    ["Answer", "Answering", "Answered", "pending questions"],
    "question-respond",
  ),
  weave_thread_configuration: tool(
    ["Read", "Reading", "Read", "thread configuration"],
    "thread-configuration",
  ),
  weave_thread_configure: tool(
    ["Use", "Using", "Used", "thread model settings"],
    "thread-configure",
  ),
  weave_thread_transfer: tool(["Use", "Using", "Used", "thread transfers"], "thread-fork"),
  weave_thread_fork: tool(["Fork", "Forking", "Requested a fork of", "this thread"], "thread-fork"),
  weave_thread_merge_back: tool(
    ["Merge", "Merging", "Requested a merge of", "thread context"],
    "thread-merge",
  ),
  weave_thread_search: tool(["Search", "Searching", "Searched", "thread content"], "thread-search"),
  weave_thread_transfers: tool(["Read", "Reading", "Read", "thread transfers"], "thread-transfers"),
  weave_thread_organize: tool(
    ["Organize", "Organizing", "Organized", "a thread"],
    "thread-organize",
  ),
  weave_thread_update: tool(
    ["Update", "Updating", "Updated", "Weave thread metadata"],
    "thread-update",
  ),
  weave_worktree_list: tool(["List", "Listing", "Listed", "workspace branches"], "worktree-list"),
  weave_xwing_environment_list: tool(
    ["List", "Listing", "Listed", "Xwing environments"],
    "worktree-list",
  ),
  weave_xwing_environment_threads: tool(
    ["List", "Listing", "Listed", "an Xwing environment's threads"],
    "thread-list",
  ),
  weave_xwing_environment_select: tool(
    ["Move", "Moving", "Moved", "a thread to an Xwing environment"],
    "worktree-handoff",
  ),
  weave_preview_list: tool(["List", "Listing", "Listed", "preview tabs"], "browser", "browser"),
  weave_preview_close: tool(["Close", "Closing", "Closed", "a preview tab"], "browser", "browser"),
  terminal_list: tool(["List", "Listing", "Listed", "thread terminals"], "terminal"),
  terminal_read: tool(["Read", "Reading", "Read", "terminal output"], "terminal"),
  terminal_send: tool(["Send", "Sending", "Sent", "terminal input"], "terminal"),
  weave_environment_read: tool(
    ["Read", "Reading", "Read", "environment preferences"],
    "environment-read",
  ),
  weave_environment_links: tool(
    ["List", "Listing", "Listed", "linked environments"],
    "environment-links",
  ),
  weave_environment_link: tool(
    ["Ask to link", "Asking to link", "Asked to link", "an environment"],
    "environment-link",
  ),
  weave_environment_unlink: tool(
    ["Forget", "Forgetting", "Forgot", "a linked environment"],
    "environment-unlink",
  ),
  weave_environment_preferences_update: tool(
    ["Update", "Updating", "Updated", "environment preferences"],
    "environment-update",
  ),
  weave_theme_read: tool(["Read", "Reading", "Read", "themes"], "theme-read"),
  weave_theme_set: tool(["Set", "Setting", "Set", "the theme"], "theme-set"),
  weave_thread_launch: tool(
    ["Launch", "Launching", "Launched", "a project thread"],
    "thread-create",
  ),
  weave_project_list: tool(["List", "Listing", "Listed", "projects"], "project-list"),
  weave_project_read: tool(["Read", "Reading", "Read", "a project"], "project-read"),
  weave_project_create: tool(
    ["Register", "Registering", "Registered", "a project"],
    "project-create",
  ),
  weave_project_update: tool(["Update", "Updating", "Updated", "a project"], "project-update"),
  weave_project_delete: tool(["Delete", "Deleting", "Deleted", "a project"], "project-delete"),
  weave_project_clone: tool(["Clone", "Cloning", "Cloned", "a repository"], "project-clone"),
  weave_attachment_prepare_upload: tool(
    ["Prepare", "Preparing", "Prepared", "an attachment upload"],
    "attachment-prepare",
  ),
  weave_attachment_discard: tool(
    ["Discard", "Discarding", "Discarded", "a pending attachment"],
    "attachment-discard",
  ),
  weave_thread_send_attachments: tool(
    ["Send", "Sending", "Sent", "attachments"],
    "attachment-send",
  ),
  html_preview: tool(["Preview", "Previewing", "Previewed", "an HTML page"], "html-preview"),
  html_render: tool(["Render", "Rendering", "Rendered", "an HTML page"], "html-render"),
  send_to_user: tool(["Send", "Sending", "Sent", "a message"], "send-to-user"),
  flag_for_user: tool(["Flag", "Flagging", "Flagged", "a passage"], "send-to-user"),
  question_ask: tool(["Ask", "Asking", "Asked", "questions"], "thread-question-ask"),
  design_ask: tool(["Ask", "Asking", "Asked", "design choices"], "thread-question-ask"),
  question_list: tool(["List", "Listing", "Listed", "questions"], "thread-question-list"),
  question_update: tool(["Update", "Updating", "Updated", "a question"], "thread-question-update"),
};

export const WEAVE_MCP_TOOL_NAMES: ReadonlySet<string> = new Set(Object.keys(WEAVE_MCP_TOOLS));

function normalizeWeaveMcpToolLabel(value: string): string {
  const withoutSuffix = value.replace(/\s+(?:complete|completed)\s*$/i, "").trim();
  // Antigravity ACP prefixes native MCP tool titles with "Run " or "Running "; only strip
  // before a known MCP/Weave server prefix so arbitrary shell titles like "Run tests" stay untouched.
  return withoutSuffix.replace(/^(?:Run|Running)\s+(?=(?:mcp[-_]{1,2}|weave|t3[-_ ]?code))/i, "");
}

// Timelines resolve every work row's tool name on each update; names repeat across updates.
// ACP titles can carry whole commands, so long labels are parsed but not kept.
const toolNameCache = new Map<string, string | null>();
const TOOL_NAME_CACHE_LIMIT = 10_000;
const TOOL_NAME_CACHE_MAX_KEY_LENGTH = 256;

function resolveWeaveMcpToolName(value: string): string | null {
  if (value.length > TOOL_NAME_CACHE_MAX_KEY_LENGTH) return parseWeaveMcpToolName(value);
  const cached = toolNameCache.get(value);
  if (cached !== undefined) return cached;
  const name = parseWeaveMcpToolName(value);
  if (toolNameCache.size >= TOOL_NAME_CACHE_LIMIT) toolNameCache.clear();
  toolNameCache.set(value, name);
  return name;
}

// ACP tool prefixes vary; match loosely but require a known display-name entry.
function parseWeaveMcpToolName(value: string): string | null {
  const label = normalizeWeaveMcpToolLabel(value);
  const mcpMatch = /^mcp__(?<server>.+?)__(?<tool>.+)$/i.exec(label);
  if (mcpMatch?.groups) {
    const { server, tool } = mcpMatch.groups;
    return server !== undefined &&
      tool !== undefined &&
      WEAVE_MCP_SERVER_ALIASES.has(server.toLowerCase())
      ? canonicalToolName(tool)
      : null;
  }

  // A server prefix: "weave", the display name "Weavewing", or a pre-rename "t3-code" form.
  const prefixed =
    /^(?:mcp[-_]{1,2})?(?:weavewing|weave(?:[-_]direct)?|t3[-_ ]?code(?:[-_]direct)?)(?:\s*·\s*|__|[-_.:/ ])(?<tool>.+)$/i.exec(
      label,
    );
  for (const candidate of [label, prefixed?.groups?.tool]) {
    if (candidate === undefined) continue;
    const name = canonicalToolName(candidate);
    if (Object.hasOwn(WEAVE_MCP_TOOLS, name)) return name;
  }
  // OpenCode 2 thread prefixes can contain underscores; choose the longest known tool-name suffix.
  if (!/^(?:weave|t3-code)-/i.test(label)) return null;
  let longest: string | null = null;
  for (const tool of Object.keys(WEAVE_MCP_TOOLS)) {
    const legacy = tool.startsWith("weave_") ? `t3_${tool.slice("weave_".length)}` : null;
    const matches = label.endsWith(`_${tool}`) || (legacy !== null && label.endsWith(`_${legacy}`));
    if (matches && tool.length > (longest?.length ?? 0)) longest = tool;
  }
  return longest;
}

export function resolveWeaveMcpToolId(toolName: string | null | undefined): string | null {
  const name = toolName == null ? null : resolveWeaveMcpToolName(toolName);
  return name !== null && Object.hasOwn(WEAVE_MCP_TOOLS, name) ? name : null;
}

/** Weave calls that carry a message to another thread. */
export function resolveWeaveMcpMessageTool(toolName: string | null | undefined) {
  const tool = resolveWeaveMcpToolId(toolName);
  return tool === "weave_thread_send" ||
    tool === "weave_thread_send_attachments" ||
    tool === "weave_thread_launch" ||
    tool === "delegate_task"
    ? tool
    : null;
}

type SummaryInput = Readonly<Record<string, unknown>>;

const asSummaryInput = (input: unknown): SummaryInput | undefined =>
  typeof input === "object" && input !== null ? (input as SummaryInput) : undefined;

/** Action tools present each call as the single-purpose tool its action replaced. */
const ACTION_TOOLS: Readonly<Record<string, (action: string) => string | undefined>> = {
  preview_act: (action) => `preview_${action}`,
  weave_queue: (action) => `weave_queue_${action}`,
  weave_pending_request: (action) => `weave_pending_request_${action}`,
  weave_thread_transfer: (action) =>
    ({
      fork: "weave_thread_fork",
      merge_back: "weave_thread_merge_back",
      status: "weave_thread_transfers",
    })[action],
};

/** Pass the call's input so an action tool resolves to the labels and summary of its action. */
export function resolveWeaveMcpToolDefinition(
  toolName: string | null | undefined,
  input?: unknown,
): WeaveMcpToolDefinition | null {
  const name = toolName == null ? null : resolveWeaveMcpToolName(toolName);
  if (name === null || !Object.hasOwn(WEAVE_MCP_TOOLS, name)) return null;
  const action = asSummaryInput(input)?.action;
  const actionTool = typeof action === "string" ? ACTION_TOOLS[name]?.(action) : undefined;
  return actionTool !== undefined && Object.hasOwn(WEAVE_MCP_TOOLS, actionTool)
    ? WEAVE_MCP_TOOLS[actionTool]!
    : WEAVE_MCP_TOOLS[name]!;
}

/** Tools whose summary depends on which fields a call sets. */
const ACTION_SUMMARIES: Readonly<
  Record<string, (input: SummaryInput) => WeaveMcpToolSummaryAction | undefined>
> = {
  weave_thread_configure: ({ modelSelection }) =>
    modelSelection === undefined ? "thread-configuration" : "thread-configure",
  schedule_task: ({ scheduledTaskId }) =>
    scheduledTaskId === undefined ? "schedule-create" : "schedule-update",
};

export function resolveWeaveMcpSummaryAction(
  toolName: string | null | undefined,
  input: unknown,
): WeaveMcpToolSummaryAction | null {
  const definition = resolveWeaveMcpToolDefinition(toolName, input);
  if (definition === null) return null;
  const summarize = ACTION_SUMMARIES[resolveWeaveMcpToolName(toolName!) ?? ""];
  const fields = asSummaryInput(input);
  return (fields && summarize?.(fields)) ?? definition.summaryAction;
}

export function resolveWeaveMcpToolPresentation(
  toolName: string | null | undefined,
  input?: unknown,
): WeaveMcpToolPresentation | null {
  const definition = resolveWeaveMcpToolDefinition(toolName, input);
  return definition === null ? null : { displayName: definition.displayName, logo: "weave" };
}
