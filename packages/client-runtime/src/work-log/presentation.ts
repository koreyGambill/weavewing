import {
  isOrchestrationV2WorkActive,
  isToolLifecycleItemType,
  type AssetResource,
  type RuntimeItemStatus,
  type ToolActivitySource,
  type ToolActivitySurface,
  type ToolActivityIcon,
  type OrchestrationV2Run,
  type OrchestrationV2TurnItem,
  type ThreadId,
} from "@weave/contracts";
import * as DateTime from "effect/DateTime";
import type { ToolCallVisibility } from "@weave/contracts/settings";
import {
  resolveWeaveMcpSummaryAction,
  resolveWeaveMcpToolDefinition,
  type WeaveMcpToolDefinition,
  type WeaveMcpToolSummaryAction,
} from "@weave/shared/weaveMcpToolPresentation";
import { classifyMarkdownImageSource } from "@weave/client-runtime/markdown-images";
import { resolveMediaSource } from "@weave/client-runtime/media-source";
import { sourceControlClients } from "@weave/client-runtime/source-control-clients";
import { isWorkspaceImagePreviewPath } from "@weave/shared/mediaPreview";
import { formatTokens } from "@weave/shared/usageFormat";
import { isJavaScriptReplTool, classifyToolActivity } from "@weave/shared/toolActivity";
import { toolOutputIndicatesFailure } from "@weave/shared/toolOutput";

import {
  summarizeWeaveToolCalls,
  outgoingWeaveMessage,
  type OutgoingWeaveMessage,
  weaveToolResultIndicatesFailure,
  type WeaveToolSummaryCall,
} from "@weave/client-runtime/weaveToolSummary";

export type WorkLogToolLifecycleStatus = RuntimeItemStatus | "stopped" | "idle";

export function toolItemForDisplay(item: OrchestrationV2TurnItem): OrchestrationV2TurnItem {
  switch (item.type) {
    case "command_execution":
    case "dynamic_tool": {
      const { output: _output, ...displayItem } = item;
      return displayItem;
    }
    case "file_change": {
      const { diffStr, oldStr: _oldStr, newStr: _newStr, ...displayItem } = item;
      // A failed edit's diffStr holds the provider's error, not a diff.
      return item.status === "failed" && diffStr?.trim()
        ? { ...displayItem, diffStr }
        : displayItem;
    }
    default:
      return item;
  }
}

type CompactionLabelItem = Pick<
  Extract<OrchestrationV2TurnItem, { type: "compaction" }>,
  "status" | "beforeTokenCount" | "afterTokenCount"
>;

function contextCompactionTokenCounts(
  item: CompactionLabelItem,
): { readonly before: string; readonly after: string } | null {
  if (
    item.status === "running" ||
    item.beforeTokenCount === undefined ||
    item.afterTokenCount === undefined
  ) {
    return null;
  }
  return { before: formatTokens(item.beforeTokenCount), after: formatTokens(item.afterTokenCount) };
}

export function contextCompactionLabel(item: CompactionLabelItem): string {
  if (item.status === "failed") return "Context compaction failed";
  if (item.status === "cancelled" || item.status === "interrupted")
    return "Context compaction stopped";
  if (isOrchestrationV2WorkActive(item.status)) return "Compacting context";
  const tokens = contextCompactionTokenCounts(item);
  return tokens
    ? `Context compacted ${tokens.before} → ${tokens.after} tokens`
    : "Context compacted";
}

/**
 * How a compaction command ended when the provider reported no compaction of its own, or null
 * while its run is unknown or unsettled.
 */
export function compactionCommandOutcome(
  run: Pick<OrchestrationV2Run, "status" | "completedAt"> | undefined,
): { readonly label: string; readonly failed?: true; readonly finishedAt?: string } | null {
  switch (run?.status) {
    case "completed":
      return {
        label: "Context compacted",
        ...(run.completedAt === null ? {} : { finishedAt: DateTime.formatIso(run.completedAt) }),
      };
    case "failed":
      return { label: "Context compaction failed", failed: true };
    case "cancelled":
    case "interrupted":
      return { label: "Context compaction stopped" };
    default:
      return null;
  }
}

/**
 * A finished compaction in plain words: what happened, when, and that nothing is gone. `short` is
 * for narrow widths. `formatTime` gives the time of day in the client's own clock format.
 */
export function contextCompactionExplanation(
  finishedAt: string,
  formatTime: (iso: string) => string,
  now: DateTime.DateTime = DateTime.nowUnsafe(),
): { readonly full: string; readonly short: string } {
  const finished = DateTime.makeUnsafe(finishedAt);
  const same = (options: Intl.DateTimeFormatOptions) =>
    DateTime.formatLocal(finished, options) === DateTime.formatLocal(now, options);
  const day = same({ year: "numeric", month: "numeric", day: "numeric" })
    ? ""
    : `on ${DateTime.formatLocal(finished, {
        month: "short",
        day: "numeric",
        ...(same({ year: "numeric" }) ? {} : { year: "numeric" }),
      })} `;
  // The time stays whole where the sentence wraps.
  const when = `${day}at ${formatTime(finishedAt).replaceAll(" ", "\u00a0")}`;
  return {
    full: `Earlier messages were summarized ${when} so the agent could keep going. You can still read them all.`,
    short: `Summarized ${when}. You can still read everything.`,
  };
}

export interface WorkLogPresentationEntry {
  readonly questionAnswer?: import("@weave/contracts").UserInputAttachmentAnswerPayload;
  readonly id: string;
  readonly createdAt: string;
  readonly label: string;
  readonly tone: "thinking" | "tool" | "info" | "error";
  readonly command?: string;
  readonly rawCommand?: string;
  readonly detail?: string;
  readonly viewedImagePath?: string;
  readonly changedFiles?: ReadonlyArray<string>;
  readonly toolTitle?: string;
  readonly toolData?: unknown;
  readonly requestKind?: string;
  readonly itemType?: OrchestrationV2TurnItem["type"];
  readonly toolLifecycleStatus?: WorkLogToolLifecycleStatus;
  readonly structuredPayload?: OrchestrationV2TurnItem;
  readonly toolSource?: ToolActivitySource;
  readonly toolSurface?: ToolActivitySurface;
  readonly toolIcon?: ToolActivityIcon;
}

export type ToolGroupAction =
  | "link-pr"
  | "unlink-pr"
  | "list-prs"
  | "watch-pr"
  | "unwatch-pr"
  | "read"
  | "edit"
  | "command"
  | "thread-create"
  | "browser"
  | "device"
  | "code-search"
  | "search"
  | "other"
  | "update";

export type ToolGroupSummaryKind =
  | "pull-request"
  | ToolGroupAction
  | "dynamic-tool"
  | "reasoning"
  | "agent-tool"
  | "tone-tool"
  | "mixed";

export type WorkLogIconName =
  | "bot"
  | "brain"
  | "browser"
  | "check"
  | "circle-alert"
  | "code"
  | "computer"
  | "device"
  | "eye"
  | "globe"
  | "hammer"
  | "list-todo"
  | "lock"
  | "message-circle"
  | "pull-request"
  | "search"
  | "square-pen"
  | "stop"
  | "weave"
  | "terminal"
  | "warning"
  | "wrench"
  | "x"
  | "zap";

export const workLogIcons = {
  bot: { iconName: "bot", label: "Subagent" },
  brain: { iconName: "brain", label: "Thinking" },
  browser: { iconName: "browser", label: "Browser" },
  check: { iconName: "check", label: "Update" },
  "list-todo": { iconName: "list-todo", label: "To-do list" },
  "circle-alert": { iconName: "circle-alert", label: "Error" },
  computer: { iconName: "computer", label: "Computer use" },
  code: { iconName: "code", label: "JavaScript" },
  device: { iconName: "device", label: "Device" },
  eye: { iconName: "eye", label: "Read file" },
  globe: { iconName: "globe", label: "Searched web" },
  hammer: { iconName: "hammer", label: "Tools" },
  "message-circle": { iconName: "message-circle", label: "Message" },
  search: { iconName: "search", label: "Searched code" },
  "square-pen": { iconName: "square-pen", label: "Edited file" },
  terminal: { iconName: "terminal", label: "Ran command" },
  "pull-request": { iconName: "pull-request", label: "Pull request" },
  weave: { iconName: "weave", label: "Created thread" },
  stop: { iconName: "stop", label: "Stopped" },
  lock: { iconName: "lock", label: "Permission request" },
  warning: { iconName: "warning", label: "Warning" },
  wrench: { iconName: "wrench", label: "Tool" },
  x: { iconName: "x", label: "Failed" },
  zap: { iconName: "zap", label: "Tool" },
} as const satisfies {
  readonly [Name in WorkLogIconName]: { readonly iconName: Name; readonly label: string };
};

export interface WorkLogIconPresentation {
  readonly iconName: WorkLogIconName;
  readonly label: string;
}

export function toolGroupIconPresentation(kind: ToolGroupSummaryKind): WorkLogIconPresentation {
  switch (kind) {
    case "pull-request":
    case "link-pr":
    case "unlink-pr":
    case "list-prs":
    case "watch-pr":
    case "unwatch-pr":
      return workLogIcons["pull-request"];
    case "read":
      return workLogIcons["eye"];
    case "edit":
      return workLogIcons["square-pen"];
    case "command":
      return workLogIcons["terminal"];
    case "thread-create":
      return workLogIcons["weave"];
    case "browser":
      return workLogIcons["browser"];
    case "device":
      return workLogIcons["device"];
    case "search":
      return workLogIcons["globe"];
    case "code-search":
      return workLogIcons["search"];
    case "other":
      return workLogIcons["wrench"];
    case "dynamic-tool":
      return workLogIcons["hammer"];
    case "reasoning":
      return workLogIcons["brain"];
    case "agent-tool":
      return workLogIcons["bot"];
    case "tone-tool":
      return workLogIcons["zap"];
    case "update":
      return { iconName: "hammer", label: "Updates" };
    case "mixed":
      return workLogIcons["hammer"];
  }
}

export function workEntryIconPresentation(
  workEntry: WorkLogPresentationEntry,
): WorkLogIconPresentation {
  const icon = workEntryFallbackIconPresentation(workEntry);
  if (
    workEntry.toolSource?.kind === "integration" &&
    (workEntry.toolIcon ?? workEntry.toolSource.icon)
  ) {
    return { ...icon, label: workEntry.toolSource.name };
  }
  return icon;
}

function workEntryFallbackIconPresentation(
  workEntry: WorkLogPresentationEntry,
): WorkLogIconPresentation {
  if (workEntry.structuredPayload?.type === "notification") {
    if (workEntry.structuredPayload.outcome === "failed") return workLogIcons["circle-alert"];
    const source = workEntry.structuredPayload.source;
    switch (source.kind) {
      case "subagent":
      case "delegated_task":
        return workLogIcons["bot"];
      case "command":
        return workLogIcons["terminal"];
      case "monitor":
        return { iconName: "eye", label: "Monitor" };
      case "thread_reply":
        return { iconName: "message-circle", label: "Thread reply" };
      case "thread_replies":
        return { iconName: "message-circle", label: "Thread replies" };
      case "background_task":
        return { iconName: "zap", label: "Background task" };
      case "system":
        return workLogIcons["weave"];
      default:
        source satisfies never;
        return workLogIcons["zap"];
    }
  }
  switch (workEntry.itemType) {
    case "fork":
      return { iconName: "zap", label: "Forked thread" };
    case "system_notice":
      return workEntry.structuredPayload?.type === "system_notice" &&
        workEntry.structuredPayload.level === "info"
        ? { iconName: "zap", label: "Notice" }
        : workLogIcons.warning;
    case "run_interrupt_request":
      return { iconName: "stop", label: "Stop request" };
    case "run_interrupt_result":
      return workLogIcons.stop;
    case "error": {
      const item = workEntry.structuredPayload;
      return item?.type === "error" && item.failure.class === "usage_limit"
        ? item.status === "completed"
          ? workLogIcons.check
          : { iconName: "warning", label: "Usage limit" }
        : workLogIcons["circle-alert"];
    }
    case "secret_request":
      return { iconName: "lock", label: "Secret request" };
    case "reasoning":
      return workLogIcons.brain;
    case "subagent":
      return workLogIcons.bot;
  }
  if (workEntry.itemType === "user_input_request" || workEntry.itemType === "approval_request") {
    return {
      iconName: workEntry.requestKind === "permission" ? "lock" : "message-circle",
      label: workEntry.itemType === "user_input_request" ? "Question" : "Approval request",
    };
  }
  if (workEntry.itemType === "todo_list") return workLogIcons["list-todo"];
  if (workEntry.toolSurface) return workLogIcons[workEntry.toolSurface];
  if (
    workEntry.structuredPayload?.type === "dynamic_tool" &&
    isJavaScriptReplTool(workEntry.structuredPayload.toolName)
  )
    return workLogIcons["code"];
  const toolPresentation = resolveWorkEntryToolPresentation(workEntry);
  if (toolPresentation) return workLogIcons[toolPresentation.icon];
  const action = toolGroupAction(workEntry);
  if (action !== "other") return toolGroupIconPresentation(action);

  if (workEntry.itemType === "dynamic_tool") return workLogIcons.wrench;

  return workLogIcons[
    workEntry.tone === "error"
      ? "circle-alert"
      : workEntry.tone === "thinking"
        ? "brain"
        : workEntry.tone === "info"
          ? "check"
          : "zap"
  ];
}

export function normalizeCompactToolLabel(value: string): string {
  return value.replace(/\s+(?:complete|completed)\s*$/i, "").trim();
}

function workEntryToolName(
  entry: Pick<WorkLogPresentationEntry, "label" | "toolTitle" | "toolData" | "structuredPayload">,
): string | undefined {
  const item = entry.structuredPayload;
  if (item?.type === "dynamic_tool" && item.toolName) return item.toolName;
  const data = asRecord(entry.toolData);
  if (typeof data?.server === "string" && typeof data.tool === "string") {
    return `${data.server}.${data.tool}`;
  }
  if (typeof data?.toolName === "string") return data.toolName;
  return resolveWeaveMcpToolDefinition(entry.toolTitle) ? entry.toolTitle : entry.label;
}

function workEntryToolInput(
  entry: Pick<WorkLogPresentationEntry, "toolData" | "structuredPayload">,
): unknown {
  const item = entry.structuredPayload;
  const data = asRecord(entry.toolData);
  return item?.type === "dynamic_tool"
    ? item.input
    : (data?.arguments ?? data?.input ?? data?.rawInput);
}

function workEntryToolOutput(
  entry: Pick<WorkLogPresentationEntry, "toolData" | "structuredPayload">,
): unknown {
  const item = entry.structuredPayload;
  const data = asRecord(entry.toolData);
  return item?.type === "dynamic_tool"
    ? item.output
    : (data?.output ?? data?.result ?? data?.rawOutput ?? data?.content);
}

function resolveWeaveMcpToolPresentation(
  definition: WeaveMcpToolDefinition | null,
  status: string | undefined,
  data?: unknown,
) {
  if (!definition) return null;
  const [action, running, completed, detail] = definition.labels;
  const verb =
    status === "inProgress"
      ? running
      : status === "completed"
        ? completed
        : status === "failed"
          ? `Failed to ${action.toLowerCase()}`
          : status === "declined"
            ? `Declined to ${action.toLowerCase()}`
            : status === "stopped"
              ? `Stopped ${running.toLowerCase()}`
              : running;

  const actionKind =
    definition.summaryAction === "link-pr" ||
    definition.summaryAction === "unlink-pr" ||
    definition.summaryAction === "list-prs" ||
    definition.summaryAction === "watch-pr" ||
    definition.summaryAction === "unwatch-pr"
      ? definition.summaryAction
      : undefined;
  const payload = asRecord(data);
  const input =
    asRecord(payload?.arguments) ?? asRecord(payload?.input) ?? asRecord(payload?.rawInput);
  const urlTarget =
    typeof input?.url === "string" ? sourceControlClients.parseChangeRequestUrl(input.url) : null;
  const number = urlTarget?.link.number ?? input?.number;
  const { shortLabel } = (urlTarget?.definition ?? sourceControlClients.get(undefined))
    .changeRequest;
  const target =
    actionKind !== undefined &&
    actionKind !== "list-prs" &&
    typeof number === "number" &&
    Number.isSafeInteger(number) &&
    number > 0
      ? `${shortLabel} #${number}`
      : detail;
  return {
    displayName: `${verb} ${target}`,
    icon: definition.icon,
    ...(actionKind === undefined ? {} : { action: actionKind }),
  };
}

export function liveActivityToolStatus(status: string | undefined, presentTense: boolean) {
  if (status === "failed" || status === "declined" || status === "stopped" || status === "idle") {
    return status;
  }
  if (presentTense || status === "inProgress") return "inProgress";
  return "completed";
}

export function resolveWorkEntryToolPresentation(
  entry: Pick<
    WorkLogPresentationEntry,
    "label" | "toolTitle" | "toolData" | "toolLifecycleStatus" | "structuredPayload"
  >,
  fallbackStatus?: "inProgress" | "completed",
) {
  const definition = resolveWeaveMcpToolDefinition(
    workEntryToolName(entry),
    workEntryToolInput(entry),
  );
  const status = entry.toolLifecycleStatus ?? fallbackStatus;
  return resolveWeaveMcpToolPresentation(
    definition,
    definition && weaveToolResultIndicatesFailure(workEntryToolOutput(entry)) ? "failed" : status,
    entry.toolData,
  );
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function workLogEntryIsToolLike(entry: WorkLogPresentationEntry): boolean {
  if (entry.tone === "tool" || entry.tone === "thinking" || entry.tone === "error") return true;
  if (entry.command !== undefined && entry.command.trim().length > 0) return true;
  if (entry.requestKind !== undefined) return true;
  return entry.itemType !== undefined && isToolLifecycleItemType(entry.itemType);
}

function workEntryIndicatesToolFailureFromOutput(
  entry: WorkLogPresentationEntry,
  includeCommand: boolean,
): boolean {
  if (
    entry.tone === "error" ||
    entry.toolLifecycleStatus === "failed" ||
    entry.toolLifecycleStatus === "declined"
  ) {
    return true;
  }
  // Reasoning detail is the model's own prose (often tens of KB), not tool
  // output: scanning it is slow on long threads and misreads phrases like
  // "that exit code 2 is expected" as a failed tool.
  if (!workLogEntryIsToolLike(entry) || entry.itemType === "reasoning") return false;
  if (
    resolveWeaveMcpToolDefinition(workEntryToolName(entry)) &&
    weaveToolResultIndicatesFailure(workEntryToolOutput(entry))
  ) {
    return true;
  }
  const item = entry.structuredPayload;
  if (item?.type === "command_execution") {
    // The exit code outranks text in the output or the command itself.
    if (item.exitCode !== undefined) return item.exitCode !== 0;
    if (item.outputIndicatesFailure) return true;
    if (item.output && toolOutputIndicatesFailure(item.output.slice(0, 32_768))) {
      return true;
    }
  }
  const output = includeCommand
    ? [entry.detail, entry.command].filter(Boolean).join("\n")
    : (entry.detail ?? "");
  return output.length > 0 && toolOutputIndicatesFailure(output);
}

// Rows are re-derived on every timeline update but entries are reused while
// their item is unchanged, so these per-entry checks are computed once.
const entryChecks = new WeakMap<
  WorkLogPresentationEntry,
  { failure?: boolean; displayFailure?: boolean; action?: ToolGroupAction }
>();

function checksFor(entry: WorkLogPresentationEntry) {
  let checks = entryChecks.get(entry);
  if (!checks) {
    checks = {};
    entryChecks.set(entry, checks);
  }
  return checks;
}

export function workEntryIndicatesToolFailure(entry: WorkLogPresentationEntry): boolean {
  return (checksFor(entry).failure ??= workEntryIndicatesToolFailureFromOutput(entry, true));
}

export function workEntryDisplayIndicatesToolFailure(entry: WorkLogPresentationEntry): boolean {
  return (checksFor(entry).displayFailure ??= workEntryIndicatesToolFailureFromOutput(
    entry,
    false,
  ));
}

const HIDEABLE_TOOL_CALL_ITEM_TYPES: ReadonlySet<WorkLogPresentationEntry["itemType"]> = new Set([
  "command_execution",
  "file_change",
  "file_search",
  "web_search",
  "dynamic_tool",
]);

export function workEntryHiddenByToolCallVisibility(
  entry: WorkLogPresentationEntry,
  visibility: ToolCallVisibility,
): boolean {
  if (visibility === "showAll" || !HIDEABLE_TOOL_CALL_ITEM_TYPES.has(entry.itemType)) return false;
  if (visibility !== "hideSuccessful") return true;
  return entry.toolLifecycleStatus === "completed" && !workEntryDisplayIndicatesToolFailure(entry);
}

function workLogEntryIsLocalCodeSearch(entry: WorkLogPresentationEntry): boolean {
  return (
    entry.itemType === "file_search" ||
    (entry.itemType === "web_search" &&
      /\bgrep\b/i.test(normalizeCompactToolLabel(entry.toolTitle ?? entry.label)))
  );
}

export function toolGroupAction(entry: WorkLogPresentationEntry): ToolGroupAction {
  return (checksFor(entry).action ??= computeToolGroupAction(entry));
}

function computeToolGroupAction(entry: WorkLogPresentationEntry): ToolGroupAction {
  if (entry.itemType === "thread_created") return "thread-create";
  const presentation = resolveWorkEntryToolPresentation(entry);
  if (presentation?.action !== undefined) return presentation.action;
  if (presentation?.icon === "browser") return "browser";
  if (presentation?.icon === "device") return "device";
  if (entry.requestKind === "file-read" || entry.viewedImagePath !== undefined) return "read";
  if (entry.itemType === "approval_request" || entry.itemType === "user_input_request") {
    return workLogEntryIsToolLike(entry) ? "other" : "update";
  }
  const data = asRecord(entry.toolData) ?? {};
  const toolName =
    entry.structuredPayload?.type === "dynamic_tool"
      ? entry.structuredPayload.toolName
      : typeof data.toolName === "string"
        ? data.toolName
        : entry.toolTitle;
  const classified = classifyToolActivity({
    itemType:
      entry.itemType === "command_execution" ||
      entry.itemType === "file_change" ||
      entry.itemType === "web_search"
        ? entry.itemType
        : entry.itemType === "dynamic_tool"
          ? "dynamic_tool_call"
          : undefined,
    title: entry.toolTitle ?? entry.label,
    data: {
      ...data,
      ...(toolName ? { toolName } : {}),
    },
  });
  if (classified === "read") return "read";
  if (classified === "file_change" || entry.itemType === "file_change") return "edit";
  if (classified === "command" || entry.itemType === "command_execution" || entry.command) {
    return "command";
  }
  if (classified === "search") {
    return entry.itemType === "web_search" && !workLogEntryIsLocalCodeSearch(entry)
      ? "search"
      : "code-search";
  }
  if (workLogEntryIsLocalCodeSearch(entry)) return "code-search";
  if (entry.itemType === "web_search") return "search";
  if ((entry.changedFiles?.length ?? 0) > 0) return "edit";
  return workLogEntryIsToolLike(entry) ? "other" : "update";
}

export function workEntryViewedImagePath(entry: WorkLogPresentationEntry): string | null {
  const viewedImagePath = entry.viewedImagePath?.trim();
  if (
    viewedImagePath !== undefined &&
    !/[\r\n]/.test(viewedImagePath) &&
    isWorkspaceImagePreviewPath(viewedImagePath)
  ) {
    return viewedImagePath;
  }
  const detail = entry.detail?.trim();
  return toolGroupAction(entry) === "read" &&
    detail !== undefined &&
    !/[\r\n]/.test(detail) &&
    isWorkspaceImagePreviewPath(detail)
    ? detail
    : null;
}

/** Distinct images the agent opened across a tool group, in viewing order. */
export function workEntriesViewedImagePaths(
  entries: ReadonlyArray<WorkLogPresentationEntry>,
): string[] {
  return [...new Set(entries.flatMap((entry) => workEntryViewedImagePath(entry) ?? []))];
}

export interface ViewedImageAsset {
  readonly resource: Extract<AssetResource, { readonly _tag: "media-file" }>;
  readonly alt: string;
  readonly srcFragment: string;
}

export function resolveViewedImageAsset(
  source: string,
  input: {
    readonly threadId: ThreadId;
    readonly workspaceRoot?: string | null | undefined;
  },
): ViewedImageAsset | null {
  const imageSource = classifyMarkdownImageSource(source, input.workspaceRoot ?? ".");
  if (imageSource._tag !== "WorkspaceFile") return null;
  const resolvedFilePath =
    input.workspaceRoot == null && imageSource.path.startsWith("./")
      ? imageSource.path.slice(2)
      : imageSource.path;

  const media = resolveMediaSource(source, {
    threadId: input.threadId,
    workspaceRoot: input.workspaceRoot,
    resolvedFilePath,
  });
  if (media === null || media.access !== "environment") return null;
  return { resource: media.resource, alt: media.name, srcFragment: media.srcFragment };
}

function toolGroupActionCount(
  action: ToolGroupAction,
  entries: ReadonlyArray<WorkLogPresentationEntry>,
): number {
  if (action !== "edit") return entries.length;
  const changedFiles = new Set<string>();
  let editsWithoutFileDetails = 0;
  for (const entry of entries) {
    if (!entry.changedFiles || entry.changedFiles.length === 0) {
      editsWithoutFileDetails += 1;
    } else {
      for (const file of entry.changedFiles) changedFiles.add(file);
    }
  }
  return changedFiles.size + editsWithoutFileDetails;
}

function toolGroupActionLabel(action: ToolGroupAction, count: number): string {
  switch (action) {
    case "link-pr":
      return `Linked ${count} ${count === 1 ? "pull request" : "pull requests"}`;
    case "unlink-pr":
      return `Unlinked ${count} ${count === 1 ? "pull request" : "pull requests"}`;
    case "watch-pr":
      return `Watching ${count} ${count === 1 ? "pull request" : "pull requests"}`;
    case "unwatch-pr":
      return `Stopped watching ${count} ${count === 1 ? "pull request" : "pull requests"}`;
    case "list-prs":
      return count === 1
        ? "Checked linked pull requests"
        : `Checked linked pull requests ${count} times`;
    case "read":
      return `Read ${count} ${count === 1 ? "file" : "files"}`;
    case "edit":
      return `Changed ${count} ${count === 1 ? "file" : "files"}`;
    case "command":
      return `Ran ${count} ${count === 1 ? "command" : "commands"}`;
    case "thread-create":
      return `Created ${count} ${count === 1 ? "thread" : "threads"}`;
    case "device":
      return `Used device controls ${count} ${count === 1 ? "time" : "times"}`;
    case "browser":
      return `Used browser ${count} ${count === 1 ? "time" : "times"}`;
    case "search":
      return `Searched the web ${count} ${count === 1 ? "time" : "times"}`;
    case "code-search":
      return `Searched code ${count} ${count === 1 ? "time" : "times"}`;
    case "other":
      return `Used ${count} ${count === 1 ? "tool" : "tools"}`;
    case "update":
      return `Received ${count} ${count === 1 ? "update" : "updates"}`;
  }
}

function weaveToolSummaryCall(entry: WorkLogPresentationEntry): WeaveToolSummaryCall {
  return {
    input: workEntryToolInput(entry),
    output: workEntryToolOutput(entry),
    outcome:
      entry.toolLifecycleStatus === "failed" ||
      entry.toolLifecycleStatus === "declined" ||
      entry.tone === "error"
        ? "failed"
        : entry.toolLifecycleStatus === "completed"
          ? "completed"
          : "unfinished",
  };
}

const outgoingMessageCache = new WeakMap<WorkLogPresentationEntry, OutgoingWeaveMessage | null>();

/** Outgoing messages stay visible when the surrounding work folds. */
export function workEntryOutgoingMessage(
  entry: WorkLogPresentationEntry,
): OutgoingWeaveMessage | null {
  const cached = outgoingMessageCache.get(entry);
  if (cached !== undefined) return cached;
  const message = outgoingWeaveMessage(workEntryToolName(entry), weaveToolSummaryCall(entry));
  outgoingMessageCache.set(entry, message);
  return message;
}

function summaryActionPriority(action: ToolGroupAction | WeaveMcpToolSummaryAction): number {
  switch (action) {
    case "command":
    case "edit":
    case "delegate":
    case "task-cancel":
    case "thread-create":
    case "thread-send":
    case "thread-interrupt":
    case "workflow-stop":
    case "background-wait":
    case "schedule-create":
    case "schedule-update":
    case "schedule-delete":
    case "schedule-run":
    case "thread-configure":
    case "thread-fork":
    case "thread-merge":
    case "thread-organize":
    case "thread-update":
    case "queue-edit":
    case "queue-cancel":
    case "queue-reorder":
    case "queue-steer":
    case "question-respond":
    case "worktree-handoff":
    case "project-create":
    case "project-update":
    case "project-delete":
    case "project-clone":
    case "environment-update":
    case "theme-set":
    case "attachment-prepare":
    case "attachment-discard":
    case "attachment-send":
      return 0;
    case "other":
    case "update":
      return 2;
    default:
      return 1;
  }
}

type HeldBack = "declined" | "cancelled" | "waiting";

function nativeCallKey(item: OrchestrationV2TurnItem | undefined): string | null {
  // A server's own prompt belongs to no call, and Codex gives all of one server's the same id.
  if (item?.type === "approval_request" && item.requestKind === "mcp-elicitation") return null;
  const ref = item?.nativeItemRef;
  return ref?.nativeId ? `${ref.driver}:${ref.nativeId}` : null;
}

/** What an approval kept from running, or null once it was given. */
function approvalHeldBack(
  item: Extract<OrchestrationV2TurnItem, { type: "approval_request" }>,
): HeldBack | null {
  if (item.declinedByUser === true) return "declined";
  if (item.status === "completed") return null;
  return isOrchestrationV2WorkActive(item.status) ? "waiting" : "cancelled";
}

/**
 * Splits off the calls that never ran because their approval was refused, ended or still waits.
 * Providers report such a call as failed, cancelled or running. An approval is not a call of its
 * own, so it only counts where its call is missing.
 */
function splitHeldBackCalls(entries: ReadonlyArray<WorkLogPresentationEntry>) {
  const approvals = new Map<string, HeldBack | null>();
  const calls = new Set<string>();
  for (const { structuredPayload: item } of entries) {
    const key = nativeCallKey(item);
    if (key === null) continue;
    if (item?.type === "approval_request") {
      const earlier = approvals.get(key);
      const why = approvalHeldBack(item);
      // One call can ask more than once. It cannot run while one waits or once one is refused.
      if (
        why === "waiting" ||
        (earlier !== "waiting" && (why === "declined" || earlier !== "declined"))
      )
        approvals.set(key, why);
    } else calls.add(key);
  }
  const ran: WorkLogPresentationEntry[] = [];
  const heldBack: Array<{ readonly why: HeldBack; readonly what: string }> = [];
  for (const entry of entries) {
    const item = entry.structuredPayload;
    const key = nativeCallKey(item);
    if (item?.type === "approval_request") {
      if (key !== null && calls.has(key)) continue;
      if (key !== null) calls.add(key);
      const why = key === null ? approvalHeldBack(item) : (approvals.get(key) ?? null);
      if (why === null) ran.push(entry);
      else heldBack.push({ why, what: item.requestKind === "command" ? "command" : "request" });
      continue;
    }
    const why =
      entry.toolLifecycleStatus === "declined"
        ? "declined"
        : key === null
          ? null
          : (approvals.get(key) ?? null);
    if (why === null) ran.push(entry);
    else {
      const action = toolGroupAction(entry);
      const what = action === "command" ? "command" : action === "edit" ? "file change" : "request";
      heldBack.push({ why, what });
    }
  }
  return { ran, heldBack };
}

function heldBackLabels(heldBack: ReturnType<typeof splitHeldBackCalls>["heldBack"]): string[] {
  const counts = new Map<string, { why: HeldBack; what: string; count: number }>();
  for (const { why, what } of heldBack) {
    const key = `${why}:${what}`;
    counts.set(key, { why, what, count: (counts.get(key)?.count ?? 0) + 1 });
  }
  return [...counts.values()].map(({ why, what, count }) => {
    const calls = `${count} ${what}${count === 1 ? "" : "s"}`;
    if (why === "waiting") return `${calls} ${count === 1 ? "waits" : "wait"} for your approval`;
    return `${why === "declined" ? "Declined" : "Cancelled"} ${calls}`;
  });
}

export function summarizeToolGroup(entries: ReadonlyArray<WorkLogPresentationEntry>): {
  summary: string;
  hasFailure: boolean;
} {
  const toolEntries = entries.filter((entry) => entry.itemType !== "reasoning");
  if (entries.length > 0 && toolEntries.length === 0) {
    return {
      summary: entries.length === 1 ? "Thought" : `Thought (×${entries.length})`,
      hasFailure: false,
    };
  }
  const { ran, heldBack } = splitHeldBackCalls(toolEntries);
  entries = ran;
  const groups = new Map<
    ToolGroupAction | WeaveMcpToolSummaryAction,
    {
      action: ToolGroupAction;
      weaveAction: WeaveMcpToolSummaryAction | null;
      entries: WorkLogPresentationEntry[];
    }
  >();
  const sources = new Map<string, ToolActivitySource>();
  for (const entry of entries) {
    const weaveAction = resolveWeaveMcpSummaryAction(
      workEntryToolName(entry),
      weaveToolSummaryCall(entry).input,
    );
    if (entry.toolSource && weaveAction === null) {
      sources.set(entry.toolSource.key, entry.toolSource);
      continue;
    }
    const action = toolGroupAction(entry);
    const key = weaveAction ?? action;
    const group = groups.get(key);
    if (group) group.entries.push(entry);
    else groups.set(key, { action, weaveAction, entries: [entry] });
  }
  const summaries = [...groups].map(([action, group], index) => ({
    index,
    count: group.entries.length,
    priority: summaryActionPriority(action),
    ...(group.weaveAction
      ? summarizeWeaveToolCalls(group.weaveAction, group.entries.map(weaveToolSummaryCall))
      : {
          label: toolGroupActionLabel(
            group.action,
            toolGroupActionCount(group.action, group.entries),
          ),
          failedCount: group.entries.filter(workEntryDisplayIndicatesToolFailure).length,
        }),
  }));
  const selected = [...summaries]
    .sort((a, b) => a.priority - b.priority || a.index - b.index)
    .slice(0, 2)
    .sort((a, b) => a.index - b.index);
  const labels = selected.map(({ label }) => label);
  if (sources.size > 0) {
    const sourceValues = [...sources.values()];
    const sourceNames = [...new Set(sourceValues.map((source) => source.name))];
    const formattedNames =
      sourceNames.length < 2
        ? sourceNames[0]!
        : sourceNames.length === 2
          ? sourceNames.join(" and ")
          : `${sourceNames.slice(0, -1).join(", ")}, and ${sourceNames.at(-1)}`;
    const allIntegrations = sourceValues.every((source) => source.kind === "integration");
    labels.unshift(
      `Used ${formattedNames}${allIntegrations ? ` ${sourceNames.length === 1 ? "integration" : "integrations"}` : ""}`,
    );
  }
  const sourcedCount = entries.filter(
    (entry) =>
      entry.toolSource !== undefined &&
      resolveWeaveMcpToolDefinition(workEntryToolName(entry)) === null,
  ).length;
  const remainingCount =
    entries.length - sourcedCount - selected.reduce((count, group) => count + group.count, 0);
  if (remainingCount > 0) {
    labels.push(`Performed ${remainingCount} other ${remainingCount === 1 ? "action" : "actions"}`);
  }
  labels.push(...heldBackLabels(heldBack));
  const sentenceLabels = labels.map((label, index) =>
    index === 0 ? label : label.charAt(0).toLowerCase() + label.slice(1),
  );
  const summary =
    sentenceLabels.length < 3
      ? sentenceLabels.join(" and ")
      : `${sentenceLabels.slice(0, -1).join(", ")}, and ${sentenceLabels.at(-1)}`;
  return { summary, hasFailure: summaries.some((group) => group.failedCount > 0) };
}

export function toolGroupSummaryKind(
  entries: ReadonlyArray<WorkLogPresentationEntry>,
): ToolGroupSummaryKind {
  const toolEntries = entries.filter((entry) => entry.itemType !== "reasoning");
  if (entries.length > 0 && toolEntries.length === 0) return "reasoning";
  entries = toolEntries;
  if (
    entries.length > 0 &&
    entries.every((entry) => resolveWorkEntryToolPresentation(entry)?.icon === "pull-request")
  )
    return "pull-request";
  const actions = new Set(entries.map(toolGroupAction));
  if (actions.size !== 1) return "mixed";
  const action = actions.values().next().value!;
  if (action !== "other") return action;
  const fallbackKinds = new Set(
    entries.map((entry): ToolGroupSummaryKind => {
      if (entry.itemType === "dynamic_tool") return "dynamic-tool";
      if (entry.itemType === "subagent") return "agent-tool";
      if (entry.tone === "thinking") return "agent-tool";
      if (entry.tone === "tool") return "tone-tool";
      return "other";
    }),
  );
  return fallbackKinds.size === 1 ? fallbackKinds.values().next().value! : "mixed";
}

export function liveThoughtLine(markdown: string): string {
  const heading = /^\s*\*\*([^*\r\n]+)\*\*[ \t]*\r?(?:\n|$)/.exec(markdown)?.[1];
  const text = (heading ?? markdown)
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^[ \t]*(?:#{1,6}|[-*+]|\d+\.)[ \t]+/gm, "")
    .replace(/`+|\*\*|~~/g, "")
    .replace(/(^|[^\w*])[*_]([^*_\n]+)[*_](?![\w*])/g, "$1$2")
    .replace(/\s+/g, " ")
    .trim();
  if (heading !== undefined) return text;
  const end = /[.?!]["'”’)]?(?=\s)/.exec(text);
  return end ? text.slice(0, end.index + end[0].length) : text;
}
