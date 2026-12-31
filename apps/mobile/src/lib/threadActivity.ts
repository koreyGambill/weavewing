import type {
  ThreadPendingApproval,
  ThreadPendingUserInput,
} from "@weave/client-runtime/state/thread-requests";
import type { ThreadRunSummary } from "@weave/client-runtime/state/models";
import {
  cutShortRunLabel,
  type FinishedRunTimes,
  sameFinishedRunTimes,
} from "@weave/client-runtime/state/thread-execution";
import { linkRequestTargetName } from "@weave/client-runtime/link-request";
import {
  turnItemIsReactionOnlyAssistantMessage,
  turnItemIsWorkspacePreparation,
} from "@weave/client-runtime/state/turn-item-presentation";
import type { QuestionDismissal } from "@weave/client-runtime/state/question-dismissals";
import type { ThreadCheckpointSummary } from "@weave/client-runtime/state/thread-checkpoints";
import { formatSubagentDisplayTitle } from "@weave/client-runtime/state/subagent-display";
import {
  isLiveSubagentTurnItem,
  waitingOnSubagentsLabel,
} from "@weave/client-runtime/state/subagentRuntime";
import { extractToolActivityPresentation } from "@weave/client-runtime/work-log/tool-presentation";
import {
  turnItemDetailRevision,
  turnItemHasDetail,
  turnItemNeedsDetailFetch,
  notificationDetail,
} from "@weave/client-runtime/work-log/item-detail";
import {
  commandDisplayText,
  commandProgramName,
} from "@weave/client-runtime/work-log/command-label";
import {
  contextCompactionLabel,
  liveThoughtLine,
  toolItemForDisplay,
  workEntryDisplayIndicatesToolFailure,
  liveActivityToolStatus,
  toolGroupAction,
  resolveWorkEntryToolPresentation,
  summarizeToolGroup,
  toolGroupSummaryKind,
  workEntriesViewedImagePaths,
  type ToolGroupSummaryKind,
  type WorkLogPresentationEntry,
  type WorkLogToolLifecycleStatus,
  workEntryHiddenByToolCallVisibility,
  workEntryOutgoingMessage,
} from "@weave/client-runtime/work-log/presentation";
import { parseAssistantReactions } from "@weave/shared/messageReactions";
import { matchAnswerPassages, type AnswerPassage } from "@weave/shared/answerPassages";
import type { ToolCallVisibility } from "@weave/contracts/settings";
import {
  resolveWeaveMcpToolDefinition,
  resolveWeaveMcpToolPresentation,
  type WeaveMcpToolLogo,
  type WeaveMcpToolPresentation,
} from "@weave/shared/weaveMcpToolPresentation";
import type {
  ChatAttachment,
  MessageId,
  OrchestrationV2AppThread,
  OrchestrationV2Actor,
  OrchestrationV2CreationSource,
  OrchestrationV2CompactNode,
  OrchestrationMessageContext,
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2RunAttempt,
  OrchestrationV2Run,
  OrchestrationV2RunStatus,
  OrchestrationV2TurnItem,
  OrchestrationV2UserMessageInputIntent,
  RunAttemptId,
  ScheduledTaskId,
  TrackedAnswer,
  TrackedAsk,
  TurnItemId,
} from "@weave/contracts";
import { idleCompactionOf, isCompactionCommandMessage, RunId, ThreadId } from "@weave/contracts";
import {
  classifyToolActivity,
  collectToolFilePaths,
  dynamicToolTitle,
  isJavaScriptReplTool,
  formatReadToolLabel,
  formatSearchToolLabel,
} from "@weave/shared/toolActivity";
import { claudeResumeCompactionAge } from "@weave/shared/claudeCompaction";
import { formatDuration } from "@weave/shared/orchestrationTiming";
import { truncate } from "@weave/shared/String";
import type { HtmlRenderReference } from "@weave/shared/htmlRender";
import type { McpAppReference } from "@weave/shared/mcpApp";
import {
  compactDynamicToolOutput,
  decisionIdFromToolItem,
  filedTasksFromToolItem,
  htmlRenderFromToolItem,
  sentMessageFromToolItem,
  mcpAppFromToolItem,
  questionIdsFromToolItem,
  trackedAnswerFromToolItem,
} from "@weave/shared/toolOutput";
import * as DateTime from "effect/DateTime";
import { IDLE_COMPACTION_TITLES, IDLE_COMPACTING_LABELS } from "@weave/client-runtime/user-message";
import { answerPassageParagraphEnds } from "./answerPassageMarkdown";

export type PendingApproval = ThreadPendingApproval;
export type PendingUserInput = ThreadPendingUserInput;

export interface ThreadFeedActivity {
  readonly id: string;
  readonly createdAt: string;
  readonly runId: RunId | null;
  readonly attemptId: RunAttemptId | null;
  readonly summary: string;
  readonly detail: string | null;
  readonly canExpand: boolean;
  readonly fetchesDetail: boolean;
  readonly getFullDetail: () => string | null;
  readonly getCopyText: () => string;
  readonly icon:
    | "agent"
    | "alert"
    | "browser"
    | "computer"
    | "code"
    | "check"
    | "command"
    | "edit"
    | "eye"
    | "globe"
    | "search"
    | "stop"
    | "hammer"
    | "lock"
    | "message"
    | "warning"
    | "wrench"
    | "zap";
  readonly logo: WeaveMcpToolLogo | null;
  readonly toolLike: boolean;
  readonly prominent: boolean;
  readonly status: "success" | "failure" | "neutral" | null;
  readonly lifecycleStatus: WorkLogToolLifecycleStatus;
  readonly workEntry: WorkLogPresentationEntry;
  readonly groupedToolDetail?: boolean;
  readonly live?: boolean;
  /** Lone calls carry the group header's label and id until a second call joins. */
  readonly groupStandIn?: { readonly groupId: string; readonly label: string };
  readonly projectedItem: OrchestrationV2ProjectedTurnItem;
}

export interface ThreadFeedMessage {
  readonly context?: import("@weave/contracts").OrchestrationMessageContext | undefined;
  readonly id: MessageId;
  readonly role: "user" | "assistant";
  readonly text: string;
  readonly attachments: ReadonlyArray<ChatAttachment>;
  readonly runId: RunId | null;
  readonly streaming: boolean;
  readonly inputIntent?: OrchestrationV2UserMessageInputIntent;
  readonly createdBy?: OrchestrationV2Actor;
  readonly creationSource?: OrchestrationV2CreationSource;
  readonly scheduledTaskId?: ScheduledTaskId;
  readonly senderThreadId?: ThreadId;
  readonly linkedSender?: import("@weave/contracts").OrchestrationV2LinkedSender;
  readonly idleCompaction?: import("@weave/contracts").OrchestrationV2IdleCompaction;
  readonly visibility: OrchestrationV2ProjectedTurnItem["visibility"];
  readonly sourceThreadId: ThreadId;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly projectedItem?: OrchestrationV2ProjectedTurnItem;
  readonly checkpointSummary?: ThreadCheckpointSummary;
}

export interface LocalThreadMessage {
  readonly id: MessageId;
  readonly role: string;
  readonly text: string;
  readonly context?: OrchestrationMessageContext | undefined;
  readonly attachments?: ReadonlyArray<ChatAttachment> | undefined;
  readonly streaming: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

type RawThreadFeedEntry =
  | {
      readonly type: "message";
      readonly id: string;
      readonly createdAt: string;
      readonly message: ThreadFeedMessage;
      readonly answerPassages?: ReadonlyArray<ThreadFeedAnswerPassage>;
    }
  | {
      readonly type: "activity";
      readonly id: string;
      readonly createdAt: string;
      readonly runId: RunId | null;
      readonly activity: ThreadFeedActivity;
    }
  | {
      readonly type: "html-render";
      readonly id: string;
      readonly createdAt: string;
      readonly runId: RunId | null;
      readonly render: HtmlRenderReference;
    }
  | {
      readonly type: "sent-message";
      readonly id: string;
      /** The tool call that sent it, which a flag or a Mark names in place of a message id. */
      readonly itemId: TurnItemId;
      readonly createdAt: string;
      readonly runId: RunId | null;
      readonly text: string;
    }
  | {
      readonly type: "mcp-app";
      readonly id: string;
      readonly createdAt: string;
      readonly runId: RunId | null;
      /** The thread and item that own the app; a fork's inherited app is its source's. */
      readonly sourceThreadId: ThreadId;
      readonly itemId: TurnItemId;
      readonly revision: string;
      readonly app: McpAppReference;
    };

export type ThreadFeedEntry = ThreadFeedEntryContent & {
  readonly continuesWorkLog?: boolean;
  readonly checkpointSummary?: ThreadCheckpointSummary;
};

/** Identifies feed rows tucked under the legacy rewind's Earlier conversation control. */
export function isLegacyArchivedFeedEntry(input: {
  readonly threadId: ThreadId;
  readonly runs: ReadonlyArray<Pick<OrchestrationV2Run, "id" | "ordinal" | "threadId">> | undefined;
  readonly ranges: ReadonlyArray<
    NonNullable<OrchestrationV2AppThread["lineage"]["contextArchive"]>
  >;
  readonly rewindCreatedAt: string | undefined;
  readonly archiveImportedHistory: boolean | undefined;
}): (entry: ThreadFeedEntry) => boolean {
  const ranges = input.ranges.filter((range) => range.splitAfterRunOrdinal === undefined);
  const archivedRunIds = new Set(
    input.runs
      ?.filter(
        (run) =>
          run.threadId === input.threadId &&
          ranges.some(
            (range) =>
              run.ordinal >= range.fromRunOrdinal && run.ordinal <= range.throughRunOrdinal,
          ),
      )
      .map((run) => run.id),
  );
  const hasFirstArchive = ranges.some((range) => range.fromRunOrdinal === 1);
  return (entry) => {
    const runId = entry.type === "message" ? entry.message.runId : entry.runId;
    return (
      (runId !== null && archivedRunIds.has(runId)) ||
      (hasFirstArchive &&
        input.rewindCreatedAt !== undefined &&
        entry.createdAt < input.rewindCreatedAt &&
        ((runId === null && input.archiveImportedHistory === true) ||
          (entry.type === "message" && entry.message.visibility === "inherited") ||
          (entry.type === "activity-group" &&
            entry.activities.every(
              (activity) => activity.projectedItem.visibility === "inherited",
            ))))
    );
  };
}

interface ThreadFeedAnswerPassage {
  readonly ask: TrackedAsk;
  readonly answer: TrackedAnswer;
  readonly paragraphEnd: number;
}

type ThreadFeedEntryContent =
  | (QuestionDismissal & { readonly type: "question-dismissed" })
  | Extract<RawThreadFeedEntry, { type: "message" | "html-render" | "sent-message" | "mcp-app" }>
  | {
      readonly type: "tracked-answer";
      readonly id: string;
      readonly createdAt: string;
      readonly runId: RunId | null;
      readonly ask: TrackedAsk;
      readonly answer: TrackedAnswer;
      readonly placedInline?: true;
    }
  | {
      readonly type: "activity-group";
      readonly id: string;
      readonly createdAt: string;
      readonly runId: RunId | null;
      readonly activities: ReadonlyArray<ThreadFeedActivity>;
    }
  | {
      readonly type: "work-toggle";
      readonly id: string;
      readonly createdAt: string;
      readonly runId: RunId | null;
      readonly groupId: string;
      readonly hiddenCount: number;
      readonly expanded: boolean;
      readonly summary: string;
      readonly summaryKind: ToolGroupSummaryKind;
      readonly toolSurface?: WorkLogPresentationEntry["toolSurface"];
      readonly toolIcon?: WorkLogPresentationEntry["toolIcon"];
      readonly summaryToolIcon?: "browser" | "device" | "weave" | "pull-request";
      readonly hasFailure: boolean;
      readonly live: boolean;
      readonly shimmer: boolean;
      readonly thought?: string;
    }
  | {
      /** Images the agent opened in the tool group above, kept visible while the group is collapsed. */
      readonly type: "viewed-images";
      readonly id: string;
      readonly createdAt: string;
      readonly runId: RunId | null;
      readonly paths: ReadonlyArray<string>;
    }
  | {
      readonly type: "run-fold";
      readonly deferredWorkItemIds?: ReadonlyArray<string>;
      readonly id: string;
      readonly createdAt: string;
      readonly runId: RunId;
      readonly label: string;
      readonly expanded: boolean;
    }
  | {
      readonly type: "thinking";
      readonly id: string;
      readonly createdAt: string;
      readonly runId: RunId | null;
      readonly label?: string;
      /** Shown instead of "Thinking" while the provider has not started a turn. */
      readonly providerStartingLabel?: string;
    };

export interface ThreadFeedLatestRun {
  readonly runId: RunId;
  readonly status: OrchestrationV2RunStatus;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
  readonly turnEnded?: boolean;
  readonly cutShortBy?: ThreadRunSummary["cutShortBy"];
  readonly providerStartingLabel?: string;
}

/** Long Android headers can ANR despite one-line display; cap labels only, preserving expanded and copied text. */
const WORK_LOG_LABEL_MAX_LENGTH = 200;

function compactWorkEntryText(value: string): string {
  return truncate(value.replace(/\s+/gu, " "), WORK_LOG_LABEL_MAX_LENGTH);
}

/** A file path from the project folder on, so a one-line label does not cut off the file name. */
function projectRelativePath(path: string, workspaceRoot: string | null | undefined): string {
  const root = workspaceRoot?.replace(/[\\/]+$/u, "");
  return root && path.startsWith(root) && /^[\\/]/u.test(path.slice(root.length))
    ? path.slice(root.length + 1)
    : path;
}

export function workEntryRowLabel(
  entry: WorkLogPresentationEntry,
  expanded = false,
  workspaceRoot?: string | null,
): string {
  if (entry.itemType === "fork" || entry.itemType === "system_notice") return entry.label;
  if (expanded && entry.itemType === "reasoning")
    return entry.toolLifecycleStatus === "inProgress" ? "Thinking" : "Thought";
  const presentation = resolveWorkEntryToolPresentation(entry);
  if (presentation) return presentation.displayName;
  if (entry.command?.trim()) return compactWorkEntryText(commandDisplayText(entry.command));
  const action = toolGroupAction(entry);
  const isToolRead = action === "read" && entry.itemType === "dynamic_tool";
  if (action === "code-search" || action === "search") {
    const toolData =
      entry.toolData !== null &&
      typeof entry.toolData === "object" &&
      !Array.isArray(entry.toolData)
        ? (entry.toolData as Record<string, unknown>)
        : undefined;
    const searchLabel =
      entry.itemType === "file_search" ? entry.label : formatSearchToolLabel(toolData);
    if (searchLabel) return searchLabel;
  }
  if (isToolRead) {
    const [firstPath] = entry.changedFiles ?? collectToolFilePaths(entry.toolData);
    if (firstPath) {
      return formatReadToolLabel(
        projectRelativePath(firstPath, workspaceRoot),
        Math.max(0, (entry.changedFiles?.length ?? 1) - 1),
      );
    }
    if (!expanded) return "Read file";
  }
  const text =
    entry.command ??
    (isToolRead || (!expanded && (action === "code-search" || action === "search"))
      ? null
      : entry.detail) ??
    (entry.changedFiles?.length
      ? entry.changedFiles.length === 1
        ? entry.changedFiles[0]!
        : `${entry.changedFiles[0]!} +${entry.changedFiles.length - 1} more`
      : null);
  const preview = text && projectRelativePath(text, workspaceRoot);
  if (expanded) return preview?.trim() ? truncate(preview, WORK_LOG_LABEL_MAX_LENGTH) : entry.label;
  return preview ? compactWorkEntryText(preview) || entry.label : entry.label;
}

type ThreadFeedActivityGroup = Extract<ThreadFeedEntry, { readonly type: "activity-group" }>;

// Immutable source rows let retained history keep its identities while the active item streams.
const projectedEntriesCache = new WeakMap<
  OrchestrationV2ProjectedTurnItem,
  {
    readonly attemptId: RunAttemptId | null;
    readonly entries: ReadonlyArray<RawThreadFeedEntry>;
  }
>();
const localMessageEntriesCache = new WeakMap<
  LocalThreadMessage,
  Extract<RawThreadFeedEntry, { readonly type: "message" }>
>();
const activityGroupsCache = new WeakMap<ThreadFeedActivity, ThreadFeedActivityGroup>();
const failedActivityGroupsCache = new WeakMap<
  ThreadFeedActivityGroup,
  ReadonlyArray<ThreadFeedActivityGroup>
>();
const presentedActivityGroupsCache = new WeakMap<
  ThreadFeedActivityGroup,
  {
    readonly activeRunId: RunId | null;
    readonly isWorking: boolean;
    readonly activeTail: boolean;
    readonly rows: ReadonlyArray<ThreadFeedEntry>;
  }
>();
const runFoldRowsCache = new WeakMap<
  ThreadFeedEntry,
  Extract<ThreadFeedEntry, { readonly type: "run-fold" }>
>();
let cachedThinkingRow: Extract<ThreadFeedEntry, { readonly type: "thinking" }> | null = null;

export function isContextCompactionActivityGroup(entry: ThreadFeedActivityGroup): boolean {
  return (
    entry.activities.length === 1 && entry.activities[0]?.projectedItem.item.type === "compaction"
  );
}

export function threadFeedCompactionLabels(feed: ReadonlyArray<ThreadFeedEntry>) {
  const labelsByRunId = new Map<RunId, { title: string; compacting: string }>();
  const labelsByEntryId = new Map<string, { title: string; compacting: string }>();
  const pendingResumeAgeByRunId = new Map<RunId, string>();
  for (const entry of feed) {
    const reason = entry.type === "message" ? idleCompactionOf(entry.message) : undefined;
    if (entry.type === "message" && entry.message.runId !== null && reason !== undefined) {
      labelsByRunId.set(entry.message.runId, {
        title: IDLE_COMPACTION_TITLES[reason],
        compacting: IDLE_COMPACTING_LABELS[reason],
      });
    } else if (entry.type === "activity-group" && entry.runId !== null) {
      if (isContextCompactionActivityGroup(entry)) {
        const age = pendingResumeAgeByRunId.get(entry.runId);
        const labels =
          labelsByRunId.get(entry.runId) ??
          (age === undefined
            ? undefined
            : {
                title: `Context compacted after ${age} idle`,
                compacting: "Compacting…",
              });
        if (labels) labelsByEntryId.set(entry.id, labels);
        pendingResumeAgeByRunId.delete(entry.runId);
      }
      for (const activity of entry.activities) {
        const age = activity.workEntry.questionAnswer
          ? claudeResumeCompactionAge(activity.workEntry.questionAnswer)
          : null;
        if (age !== null) pendingResumeAgeByRunId.set(entry.runId, age);
      }
    }
  }
  return labelsByEntryId;
}

function isResumeCompactionAnswerGroup(entry: ThreadFeedActivityGroup): boolean {
  return entry.activities.every((activity) => {
    const answer = activity.workEntry.questionAnswer;
    return answer !== undefined && claudeResumeCompactionAge(answer) !== null;
  });
}

export function isContextHandoffActivityGroup(entry: ThreadFeedActivityGroup): boolean {
  return (
    entry.activities.length === 1 && entry.activities[0]?.projectedItem.item.type === "handoff"
  );
}

export function isSecretRequestActivityGroup(entry: ThreadFeedActivityGroup): boolean {
  return (
    entry.activities.length === 1 &&
    entry.activities[0]?.projectedItem.item.type === "secret_request"
  );
}

export function isLinkRequestActivityGroup(entry: ThreadFeedActivityGroup): boolean {
  return (
    entry.activities.length === 1 && entry.activities[0]?.projectedItem.item.type === "link_request"
  );
}

function itemDecisionId(item: OrchestrationV2TurnItem): string | undefined {
  return item.type === "dynamic_tool" && item.status === "completed"
    ? decisionIdFromToolItem(item)
    : undefined;
}

/** The decision a lone `decision_record` call wrote, whose card takes the call's place. */
export function decisionIdOfActivityGroup(entry: ThreadFeedActivityGroup): string | undefined {
  const [activity] = entry.activities;
  return entry.activities.length === 1 && activity !== undefined
    ? itemDecisionId(activity.projectedItem.item)
    : undefined;
}

function itemQuestionIds(item: OrchestrationV2TurnItem): ReadonlyArray<string> {
  return item.type === "dynamic_tool" && item.status === "completed"
    ? questionIdsFromToolItem(item)
    : [];
}

function itemTrackedAnswer(item: OrchestrationV2TurnItem) {
  return item.type === "dynamic_tool" ? trackedAnswerFromToolItem(item) : undefined;
}

/** The questions a lone `question_ask` or `design_ask` call created, whose rows take its place. */
export function questionIdsOfActivityGroup(entry: ThreadFeedActivityGroup): ReadonlyArray<string> {
  const [activity] = entry.activities;
  return entry.activities.length === 1 && activity !== undefined
    ? itemQuestionIds(activity.projectedItem.item)
    : [];
}

function itemTaskRefs(item: OrchestrationV2TurnItem): ReadonlyArray<string> {
  return item.type === "dynamic_tool" && item.status === "completed"
    ? filedTasksFromToolItem(item)
    : [];
}

/** The user tasks a lone `list_update` or `list_rewrite` call filed, whose cards take its place. */
export function taskRefsOfActivityGroup(entry: ThreadFeedActivityGroup): ReadonlyArray<string> {
  const [activity] = entry.activities;
  return entry.activities.length === 1 && activity !== undefined
    ? itemTaskRefs(activity.projectedItem.item)
    : [];
}

function isUserInputActivityGroup(entry: ThreadFeedActivityGroup): boolean {
  return entry.activities.some((activity) => activity.workEntry.questionAnswer !== undefined);
}

function capitalizePhrase(value: string): string {
  const trimmed = value.trim();
  return trimmed.length === 0 ? value : `${trimmed.charAt(0).toUpperCase()}${trimmed.slice(1)}`;
}

function memoizeValue<T>(build: () => T): () => T {
  let value: T;
  let initialized = false;
  return () => {
    if (!initialized) {
      value = build();
      initialized = true;
    }
    return value;
  };
}

function itemIsToolLike(item: OrchestrationV2TurnItem): boolean {
  return (
    item.type === "reasoning" ||
    item.type === "command_execution" ||
    item.type === "file_change" ||
    item.type === "file_search" ||
    item.type === "web_search" ||
    item.type === "approval_request" ||
    item.type === "user_input_request" ||
    item.type === "dynamic_tool" ||
    item.type === "subagent"
  );
}

function itemIsProminent(item: OrchestrationV2TurnItem): boolean {
  return (
    item.type === "fork" ||
    item.type === "thread_created" ||
    item.type === "system_notice" ||
    item.type === "proposed_plan" ||
    item.type === "secret_request" ||
    item.type === "link_request"
  );
}

function itemStatus(item: OrchestrationV2TurnItem): ThreadFeedActivity["status"] {
  if (item.type === "notification") return item.outcome === "failed" ? "failure" : null;
  if (item.type === "error") {
    if (item.status === "failed")
      return item.failure.class === "usage_limit" ? "neutral" : "failure";
    return item.status === "completed" ? "success" : "neutral";
  }
  if (!itemIsToolLike(item)) return null;
  if (item.status === "failed") return "failure";
  return item.status === "completed" ? "success" : "neutral";
}

function itemLifecycleStatus(item: OrchestrationV2TurnItem): WorkLogToolLifecycleStatus {
  switch (item.status) {
    case "pending":
    case "running":
    case "waiting":
      return "inProgress";
    case "idle":
      return "idle";
    case "completed":
      return "completed";
    case "failed":
      return "failed";
    case "cancelled":
    case "interrupted":
      return "stopped";
  }
}

function itemWorkLogTone(item: OrchestrationV2TurnItem): WorkLogPresentationEntry["tone"] {
  if (item.type === "error") return "info";
  if (item.type === "reasoning") return "thinking";
  switch (item.type) {
    case "command_execution":
    case "file_change":
    case "file_search":
    case "web_search":
    case "dynamic_tool":
    case "subagent":
      return "tool";
    default:
      return "info";
  }
}

function itemIcon(item: OrchestrationV2TurnItem): ThreadFeedActivity["icon"] {
  if (item.type === "notification") {
    const source = item.source;
    switch (source.kind) {
      case "subagent":
      case "delegated_task":
        return "hammer";
      case "command":
        return "command";
      case "monitor":
        return "eye";
      case "background_task":
      case "system":
        return "zap";
      case "thread_reply":
      case "thread_replies":
        return "message";
      default:
        source satisfies never;
        return "zap";
    }
  }
  if (item.type === "dynamic_tool") {
    const classified = classifyToolActivity({
      itemType: "dynamic_tool_call",
      data: { toolName: item.toolName ?? undefined, input: item.input },
    });
    if (classified === "read") {
      return "eye";
    }
    if (classified === "search") return "search";
  }
  switch (item.type) {
    case "reasoning":
      return "agent";
    case "command_execution":
      return "command";
    case "file_change":
      return "edit";
    case "file_search":
      return "search";
    case "web_search":
      return "globe";
    case "approval_request":
      return item.requestKind === "permission" ? "lock" : "message";
    case "user_input_request":
    case "user_message":
    case "assistant_message":
      return "message";
    case "dynamic_tool":
      return isJavaScriptReplTool(item.toolName) ? "code" : "wrench";
    case "subagent":
      return "hammer";
    case "system_notice":
      return item.level === "info" ? "zap" : "warning";
    case "run_interrupt_request":
    case "run_interrupt_result":
      return "stop";
    case "error":
      return item.failure.class === "usage_limit"
        ? item.status === "completed"
          ? "check"
          : "warning"
        : "alert";
    case "checkpoint":
    case "proposed_plan":
    case "todo_list":
      return "check";
    case "compaction":
    case "handoff":
    case "fork":
    case "thread_created":
      return "zap";
    case "secret_request":
      return "lock";
    case "link_request":
      return "globe";
  }
}

function itemToolPresentation(item: OrchestrationV2TurnItem): WeaveMcpToolPresentation | null {
  if (item.type !== "dynamic_tool") {
    return null;
  }
  return (
    resolveWeaveMcpToolPresentation(item.toolName, item.input) ??
    resolveWeaveMcpToolPresentation(item.title, item.input)
  );
}

function itemSummary(
  item: OrchestrationV2TurnItem,
  toolPresentation: WeaveMcpToolPresentation | null = null,
): string {
  if (item.type === "notification") return item.summary;
  if (item.type === "system_notice") return item.message;
  if (item.type === "compaction") return contextCompactionLabel(item);
  const title =
    (item.type === "dynamic_tool"
      ? dynamicToolTitle(item.toolName, item.input, item.title)
      : undefined) ?? item.title?.trim();
  if (item.type === "subagent") return formatSubagentDisplayTitle(title || "Subagent");
  if (title) return toolPresentation?.displayName ?? capitalizePhrase(title);
  switch (item.type) {
    case "reasoning":
      return "Thinking";
    case "command_execution":
      return "Command";
    case "file_change":
      return item.changes !== undefined && item.changes.length > 1
        ? `Changed ${item.changes.length} files`
        : `Changed ${item.fileName}`;
    case "file_search":
      return item.title?.trim() || formatSearchToolLabel(item) || "Searched files";
    case "web_search":
      return "Searched the web";
    case "approval_request":
      return "Approval requested";
    case "user_input_request":
      return "Input requested";
    case "checkpoint":
      return "Checkpoint captured";
    case "run_interrupt_request":
      return "Interrupt requested";
    case "run_interrupt_result":
      return "Run interrupted";
    case "error":
      return item.failure.class === "usage_limit" ? "Usage limit reached" : "Provider error";
    case "handoff":
      return "Context handed off";
    case "fork":
      return "Thread forked";
    case "thread_created":
      return "Thread created";
    case "secret_request":
      return item.label;
    case "link_request":
      return `Link ${linkRequestTargetName(item)}`;
    case "dynamic_tool": {
      const classified = classifyToolActivity({
        itemType: "dynamic_tool_call",
        data: { toolName: item.toolName ?? undefined, input: item.input },
      });
      if (classified === "read") {
        const [path] = collectToolFilePaths({ input: item.input });
        return formatReadToolLabel(path ?? "");
      }
      if (classified === "search") {
        return formatSearchToolLabel({ input: item.input }) ?? item.toolName ?? "Tool call";
      }
      return toolPresentation?.displayName ?? item.toolName ?? "Tool call";
    }
    case "proposed_plan":
      return "Proposed plan";
    case "todo_list":
      return "Plan updated";
    case "user_message":
      return "User message";
    case "assistant_message":
      return "Assistant message";
  }
}

function itemPreview(item: OrchestrationV2TurnItem): string | null {
  switch (item.type) {
    case "reasoning":
      return item.text || null;
    case "command_execution":
      return item.input || null;
    case "file_change":
      return item.fileName;
    case "file_search":
      return item.pattern ?? null;
    case "web_search":
      return item.patterns?.join(", ") ?? null;
    case "approval_request":
      return item.prompt ?? null;
    case "user_input_request":
      return item.questions.map((question) => question.question).join(" · ") || null;
    case "checkpoint":
      return item.files.length === 1
        ? (item.files[0]?.path ?? null)
        : `${item.files.length} changed files`;
    case "run_interrupt_request":
    case "run_interrupt_result":
    case "system_notice":
      return item.message || null;
    case "error":
      return item.failure.message;
    case "compaction":
    case "handoff":
      return item.summary ?? null;
    case "fork":
    case "thread_created":
      return item.targetThreadId;
    case "secret_request":
    case "link_request":
      return item.reason || null;
    case "subagent":
      return item.result ?? item.progress ?? item.prompt;
    case "dynamic_tool":
      return null;
    case "notification":
      return notificationDetail(item);
    case "proposed_plan":
      return item.markdown || null;
    case "todo_list":
      return `${item.steps.filter((step) => step.status === "completed").length}/${item.steps.length} completed`;
    case "user_message":
    case "assistant_message":
      return item.text || null;
  }
}

function toWorkLogEntry(
  item: OrchestrationV2TurnItem,
  createdAt: string,
  summary: string,
  detail: string | null,
): WorkLogPresentationEntry {
  const title = item.title?.trim() || null;
  const common = {
    ...extractToolActivityPresentation(item),
    id: item.id,
    createdAt,
    label: summary,
    tone: itemWorkLogTone(item),
    itemType: item.type,
    toolLifecycleStatus: itemLifecycleStatus(item),
    structuredPayload: item,
    ...(item.type === "user_input_request" && item.questionAnswer
      ? { questionAnswer: item.questionAnswer }
      : {}),
  } as const;

  switch (item.type) {
    case "reasoning":
      return { ...common, ...(item.text ? { detail: item.text } : {}) };
    case "command_execution":
      return {
        ...common,
        command: item.input,
        rawCommand: item.input,
        toolTitle: title ?? "Command",
        toolData: item,
      };
    case "file_change":
      return {
        ...common,
        changedFiles: item.changes?.length
          ? item.changes.map((change) => change.path)
          : [item.fileName],
        toolTitle: title ?? "File change",
        toolData: item,
      };
    case "file_search":
      return {
        ...common,
        ...(item.pattern ? { detail: item.pattern } : {}),
        toolTitle: title ?? "File search",
        toolData: item,
      };
    case "web_search":
      return {
        ...common,
        ...(item.patterns?.length ? { detail: item.patterns.join(", ") } : {}),
        toolTitle: title ?? "Web search",
        toolData: item,
      };
    case "checkpoint":
      return { ...common, changedFiles: item.files.map((file) => file.path), toolData: item };
    case "approval_request":
      return {
        ...common,
        ...(item.prompt ? { detail: item.prompt } : {}),
        requestKind: item.requestKind,
        toolData: item,
      };
    case "dynamic_tool":
      return {
        ...common,
        toolTitle: title ?? item.toolName ?? "Tool",
        toolData: { input: item.input, output: item.output },
      };
    default:
      return { ...common, ...(detail ? { detail } : {}), toolData: item };
  }
}

export function formatItemFullDetail(
  row: OrchestrationV2ProjectedTurnItem,
  item: OrchestrationV2TurnItem,
): string {
  return JSON.stringify(
    {
      visibility: row.visibility,
      sourceThreadId: row.sourceThreadId,
      sourceItemId: row.sourceItemId,
      item: toolItemForDisplay(item),
    },
    null,
    2,
  );
}

function toFeedActivity(
  row: OrchestrationV2ProjectedTurnItem,
  attemptId: RunAttemptId | null,
): ThreadFeedActivity {
  const item = row.item;
  const toolPresentation = itemToolPresentation(item);
  const summary = itemSummary(item, toolPresentation);
  const detail = item.type === "notification" ? null : itemPreview(item);
  const createdAt = DateTime.formatIso(item.startedAt ?? item.updatedAt);
  const workEntry = toWorkLogEntry(item, createdAt, summary, detail);
  const readPaths =
    item.type === "dynamic_tool" && toolGroupAction(workEntry) === "read"
      ? collectToolFilePaths(item)
      : null;
  const getFullDetail = memoizeValue(() =>
    item.type === "proposed_plan"
      ? item.markdown
      : readPaths
        ? readPaths.join("\n") || null
        : item.type === "notification"
          ? notificationDetail(item)
          : item.type === "system_notice"
            ? item.message
            : formatItemFullDetail(row, item),
  );
  const getCopyText = memoizeValue(() =>
    item.type === "proposed_plan"
      ? `${item.markdown.trimEnd()}\n`
      : [summary, detail, getFullDetail()]
          .filter(
            (value, index, values): value is string =>
              Boolean(value) && values.indexOf(value) === index,
          )
          .join("\n"),
  );
  return {
    id: `${row.visibility}:${row.sourceThreadId}:${row.sourceItemId}`,
    createdAt,
    runId: item.runId,
    attemptId,
    summary,
    detail,
    canExpand:
      !(item.type === "error" && item.status === "failed") &&
      (readPaths
        ? readPaths.length > 0 || turnItemNeedsDetailFetch(item)
        : turnItemHasDetail(item) || workEntry.questionAnswer !== undefined),
    fetchesDetail: turnItemNeedsDetailFetch(item),
    getFullDetail,
    getCopyText,
    icon: workEntry.toolSurface ?? itemIcon(item),
    logo: toolPresentation?.logo ?? null,
    toolLike: itemIsToolLike(item),
    prominent:
      itemIsProminent(item) ||
      itemDecisionId(item) !== undefined ||
      itemQuestionIds(item).length > 0 ||
      itemTaskRefs(item).length > 0 ||
      (item.type === "error" && item.status === "failed") ||
      workEntryOutgoingMessage(workEntry) !== null,
    status:
      item.type === "error" && item.failure.class === "usage_limit"
        ? itemStatus(item)
        : workEntryDisplayIndicatesToolFailure(workEntry)
          ? "failure"
          : itemStatus(item),
    lifecycleStatus: itemLifecycleStatus(item),
    workEntry,
    projectedItem: row,
  };
}

function singleToolCallLabel(activity: ThreadFeedActivity, expanded: boolean): string {
  if (activity.workEntry.itemType === "reasoning")
    return expanded
      ? "Thought"
      : compactWorkEntryText(activity.workEntry.detail ?? "") || "Thought";
  const presentation = resolveWorkEntryToolPresentation(activity.workEntry, "completed");
  if (presentation) return presentation.displayName;
  const command = activity.workEntry.command?.trim();
  return command ? truncate(command, WORK_LOG_LABEL_MAX_LENGTH) : activity.summary;
}

function isEmptyMessage(entry: RawThreadFeedEntry): boolean {
  return (
    entry.type === "message" &&
    entry.message.text.trim().length === 0 &&
    entry.message.attachments.length === 0
  );
}

/**
 * `onRestart` hears each entry after which no group is open, with the grouped
 * length so far: the entries before it group the same whatever follows.
 */
function groupAdjacentActivities(
  entries: ReadonlyArray<RawThreadFeedEntry>,
  childrenByRun: ReadonlyMap<RunId, ReadonlySet<string>>,
  onRestart?: (entryIndex: number, groupedLength: number) => void,
): ThreadFeedEntry[] {
  const grouped: ThreadFeedEntry[] = [];
  let firstActivityEntry: Extract<RawThreadFeedEntry, { readonly type: "activity" }> | null = null;
  let openGroupActivities: ThreadFeedActivity[] = [];
  const flushGroup = () => {
    if (firstActivityEntry === null) return;
    const cached = activityGroupsCache.get(firstActivityEntry.activity);
    if (
      cached &&
      cached.activities.length === openGroupActivities.length &&
      cached.activities.every((activity, index) => activity === openGroupActivities[index])
    ) {
      grouped.push(cached);
    } else {
      const group: ThreadFeedActivityGroup = {
        type: "activity-group",
        id: firstActivityEntry.id,
        createdAt: firstActivityEntry.createdAt,
        runId: firstActivityEntry.runId,
        activities: openGroupActivities,
      };
      activityGroupsCache.set(firstActivityEntry.activity, group);
      grouped.push(group);
    }
    firstActivityEntry = null;
    openGroupActivities = [];
  };

  for (let entryIndex = 0; entryIndex < entries.length; entryIndex += 1) {
    const entry = entries[entryIndex]!;
    if (entry.type === "activity") {
      const item = entry.activity.projectedItem.item;
      if (
        item.type === "dynamic_tool" &&
        item.runId !== null &&
        (item.status === "running" || item.status === "completed") &&
        resolveWeaveMcpToolDefinition(item.toolName)?.summaryAction === "delegate" &&
        !workEntryDisplayIndicatesToolFailure(entry.activity.workEntry)
      ) {
        const output = compactDynamicToolOutput(item.output);
        if (
          !output?.isError &&
          output?.taskId !== undefined &&
          childrenByRun.get(item.runId)?.has(output.taskId)
        )
          continue;
      }
    }
    if (isEmptyMessage(entry)) {
      continue;
    }

    if (entry.type !== "activity") {
      flushGroup();
      grouped.push(entry);
      onRestart?.(entryIndex, grouped.length);
      continue;
    }

    const isStandaloneActivity =
      entry.activity.workEntry.questionAnswer !== undefined ||
      itemTrackedAnswer(entry.activity.projectedItem.item) !== undefined ||
      entry.activity.projectedItem.item.type === "compaction" ||
      entry.activity.projectedItem.item.type === "handoff" ||
      entry.activity.projectedItem.item.type === "notification";
    if (
      isStandaloneActivity ||
      entry.activity.prominent ||
      (entry.activity.projectedItem.item.type === "subagent") !==
        (firstActivityEntry?.activity.projectedItem.item.type === "subagent") ||
      firstActivityEntry?.runId !== entry.runId ||
      (entry.activity.projectedItem.item.type === "subagent" &&
        firstActivityEntry?.activity.projectedItem.item.providerTurnId !==
          entry.activity.projectedItem.item.providerTurnId) ||
      (entry.activity.projectedItem.item.type !== "subagent" &&
        firstActivityEntry?.activity.attemptId !== entry.activity.attemptId)
    ) {
      flushGroup();
    }
    firstActivityEntry ??= entry;
    openGroupActivities.push(entry.activity);
    if (isStandaloneActivity || entry.activity.prominent) {
      flushGroup();
    }
  }
  flushGroup();
  return grouped;
}

function computeElapsedMs(startIso: string, endIso: string): number | null {
  const start = Date.parse(startIso);
  const end = Date.parse(endIso);
  return Number.isFinite(start) && Number.isFinite(end) ? Math.max(0, end - start) : null;
}

function maxIsoTimestamp(left: string | null, right: string | null): string | null {
  if (left === null) return right;
  if (right === null) return left;
  return Date.parse(right) > Date.parse(left) ? right : left;
}

function unsettledRunId(latestRun: ThreadFeedLatestRun | null): RunId | null {
  return threadFeedRunIsUnsettled(latestRun) ? latestRun.runId : null;
}

/**
 * Whether a message is held, waiting or being sent, which the feed leaves out until its turn
 * starts, so an empty feed is not an empty chat.
 */
export function threadHasUnfinishedRun(
  runs: ReadonlyArray<Pick<OrchestrationV2Run, "status">> | undefined,
): boolean {
  return (
    runs?.some(
      ({ status }) =>
        status === "queued" ||
        status === "preparing" ||
        status === "starting" ||
        status === "running" ||
        status === "waiting",
    ) ?? false
  );
}

export function threadFeedRunIsUnsettled(
  run: ThreadFeedLatestRun | null,
): run is ThreadFeedLatestRun {
  if (run === null || run.status === "queued") return false;
  return (
    run.completedAt === null ||
    run.status === "preparing" ||
    run.status === "starting" ||
    run.status === "running" ||
    run.status === "waiting"
  );
}

function threadFeedActivityIsVisible(
  activity: Pick<ThreadFeedActivity, "prominent" | "status" | "toolLike"> &
    Partial<Pick<ThreadFeedActivity, "lifecycleStatus">>,
): boolean {
  return (
    activity.prominent ||
    activity.lifecycleStatus === "stopped" ||
    activity.lifecycleStatus === "declined" ||
    activity.lifecycleStatus === "idle" ||
    !(activity.toolLike && activity.status === "neutral")
  );
}

interface ThreadFeedRunFold {
  readonly deferredWorkItemIds?: ReadonlyArray<string>;
  readonly runId: RunId;
  readonly createdAt: string;
  readonly hiddenEntryIds: ReadonlySet<string>;
  readonly label: string;
}

export function failedFeedRunIds(
  feed: ReadonlyArray<ThreadFeedEntry>,
  latestRun: ThreadFeedLatestRun | null,
) {
  const failed = new Set<RunId>();
  if (latestRun?.status === "failed") failed.add(latestRun.runId);
  for (const entry of feed) {
    if (entry.type !== "activity-group") continue;
    for (const activity of entry.activities) {
      const item = activity.projectedItem.item;
      if (
        item.type === "error" &&
        item.status === "failed" &&
        item.parentItemId === null &&
        item.runId !== null
      )
        failed.add(item.runId);
    }
  }
  return failed;
}

/**
 * The feed entry a jump to `targetId` lands on: the message with that id, or the row whose tool
 * call or plan has it, since a flag, a Mark or a search names those by their item. A sent message
 * never folds, so a loaded one is always shown.
 */
export function jumpTargetEntryId(
  feed: ReadonlyArray<ThreadFeedEntry>,
  targetId: string,
): string | null {
  const target = feed.find(
    (entry) =>
      (entry.type === "message" && entry.id === targetId) ||
      (entry.type === "sent-message" && entry.itemId === targetId) ||
      (entry.type === "activity-group" &&
        entry.activities.some(({ projectedItem }) => projectedItem.item.id === targetId)),
  );
  return target?.id ?? null;
}

/**
 * The key a run fold uses for the message `entryId`: its run, or for an
 * imported message with no run, the runless key of the user message before
 * it, or the segment after its run's last steer when `presented` shows that
 * fold. Null for user messages, which never fold.
 */
export function messageFoldRunId(
  feed: ReadonlyArray<ThreadFeedEntry>,
  entryId: string,
  presented: ReadonlyArray<{ readonly type: string; readonly runId?: RunId | null }>,
): RunId | null {
  let runlessKey: RunId | null = null;
  const lastSteerIdByRunId = new Map<RunId, string>();
  for (const entry of feed) {
    if (entry.type !== "message") continue;
    if (entry.message.role === "user") {
      if (entry.id === entryId) return null;
      if (isSteerMessage(entry.message) && entry.message.runId != null) {
        lastSteerIdByRunId.set(entry.message.runId, entry.id);
      }
      runlessKey = entry.message.runId == null ? RunId.make(`runless:${entry.id}`) : null;
    } else if (entry.id === entryId) {
      const runId = entry.message.runId ?? runlessKey;
      const steerId = runId === null ? undefined : lastSteerIdByRunId.get(runId);
      if (runId === null || steerId === undefined) return runId;
      // Tool visibility can drop all output before the steer, leaving no split.
      const steerKey = steerFoldRunId(runId, steerId);
      return presented.some((row) => row.type === "run-fold" && row.runId === steerKey)
        ? steerKey
        : runId;
    }
  }
  return null;
}

function steerFoldRunId(runId: RunId, steerEntryId: string): RunId {
  return RunId.make(`${runId}:steer:${steerEntryId}`);
}

function feedEntryFoldRunId(entry: ThreadFeedEntry, runlessKey: RunId | null): RunId | null {
  if (entry.type === "message") {
    return entry.message.role === "assistant" ? (entry.message.runId ?? runlessKey) : null;
  }
  return entry.type === "activity-group" ||
    entry.type === "html-render" ||
    entry.type === "sent-message" ||
    entry.type === "mcp-app"
    ? (entry.runId ?? runlessKey)
    : null;
}

function finalAnswerIds(feed: ReadonlyArray<ThreadFeedEntry>): ReadonlySet<MessageId> {
  const ids = new Set<MessageId>();
  for (const entry of feed) {
    if (
      entry.type === "message" &&
      entry.message.role === "assistant" &&
      entry.message.projectedItem?.item.type === "assistant_message" &&
      entry.message.projectedItem.item.phase === "final_answer"
    ) {
      ids.add(entry.message.id);
    }
  }
  return ids;
}

/**
 * Question cards can sit inside the closing reply. Scan unfiltered entries so
 * hiding tool calls cannot turn earlier commentary into part of that reply.
 */
function deriveTrailingAssistantEntryIds(
  feed: ReadonlyArray<ThreadFeedEntry>,
  start: number,
  questionCardIds: ReadonlySet<string>,
): ReadonlySet<string> {
  const promptIndexByRunId = new Map<RunId, number>();
  for (let index = start; index < feed.length; index += 1) {
    const entry = feed[index]!;
    if (
      entry.type !== "message" ||
      entry.message.role !== "user" ||
      isSteerMessage(entry.message)
    ) {
      continue;
    }
    const runId = entry.message.runId;
    if (runId != null && !promptIndexByRunId.has(runId)) promptIndexByRunId.set(runId, index);
  }
  const groupsByRunId = new Map<
    RunId,
    {
      entries: ThreadFeedEntry[];
      terminalEntryIndex: number;
      steerStartIndices: number[];
    }
  >();
  let runlessKey: RunId | null = null;
  let responseKey: RunId | null = null;
  for (let index = start; index < feed.length; index += 1) {
    const entry = feed[index]!;
    if (entry.type === "message" && entry.message.role === "user") {
      const steerGroup =
        isSteerMessage(entry.message) && entry.message.runId != null
          ? groupsByRunId.get(entry.message.runId)
          : undefined;
      if (steerGroup && steerGroup.entries.length > 0) {
        if (steerGroup.steerStartIndices.at(-1) === steerGroup.entries.length) {
          steerGroup.steerStartIndices.pop();
        }
        steerGroup.steerStartIndices.push(steerGroup.entries.length);
      }
      runlessKey = entry.message.runId == null ? RunId.make(`runless:${entry.id}`) : null;
      responseKey = entry.message.runId ?? runlessKey;
      continue;
    }
    if (
      questionCardIds.size > 0 &&
      entry.type === "activity-group" &&
      questionIdsOfActivityGroup(entry).some((id) => questionCardIds.has(id))
    ) {
      continue;
    }
    const ownRunId = feedEntryFoldRunId(entry, runlessKey);
    if (!ownRunId) continue;
    const runId =
      responseKey !== null && (promptIndexByRunId.get(ownRunId) ?? -1) > index
        ? responseKey
        : ownRunId;
    let group = groupsByRunId.get(runId);
    if (!group) {
      group = { entries: [], terminalEntryIndex: -1, steerStartIndices: [] };
      groupsByRunId.set(runId, group);
    }
    group.entries.push(entry);
    if (entry.type === "message") {
      group.terminalEntryIndex = group.entries.length - 1;
    }
  }
  const trailingIds = new Set<string>();
  for (const group of groupsByRunId.values()) {
    // Only exempt extra trailing replies when no work or tool-backed card follows the last reply.
    if (group.terminalEntryIndex < 0 || group.terminalEntryIndex !== group.entries.length - 1) {
      continue;
    }
    const trailingSegmentStart =
      group.steerStartIndices.findLast((startIndex) => startIndex <= group.terminalEntryIndex) ?? 0;
    for (let index = group.terminalEntryIndex; index >= trailingSegmentStart; index -= 1) {
      const entry = group.entries[index]!;
      if (entry.type !== "message") break;
      if (
        index !== group.terminalEntryIndex &&
        entry.message.text.trim() === "" &&
        entry.message.attachments.length === 0
      ) {
        break;
      }
      trailingIds.add(entry.id);
    }
  }
  return trailingIds;
}

function deriveThreadFeedRunFolds(
  feed: ReadonlyArray<ThreadFeedEntry>,
  latestRun: ThreadFeedLatestRun | null,
  runlessWorkActive: boolean,
  feedFailedRunIds: ReadonlySet<RunId>,
  trailingAssistantIds: ReadonlySet<string>,
  runTimes: FinishedRunTimes | undefined,
): ReadonlyMap<string, ThreadFeedRunFold> {
  const terminalAssistantMessageIdByRun = new Map<RunId, string>();
  const retainedAnswerIds = finalAnswerIds(feed);
  const interruptedRunIds = new Set<RunId>();
  const failedRunIds = new Set(feedFailedRunIds);
  const promptIndexByRunId = new Map<RunId, number>();
  for (const [index, entry] of feed.entries()) {
    if (
      entry.type !== "message" ||
      entry.message.role !== "user" ||
      entry.message.inputIntent === "steer" ||
      entry.message.inputIntent === "promoted_queued_to_steer"
    ) {
      continue;
    }
    const runId = entry.message.runId;
    if (runId != null && !promptIndexByRunId.has(runId)) promptIndexByRunId.set(runId, index);
  }
  const groupsByRunId = new Map<
    RunId,
    {
      entries: ThreadFeedEntry[];
      startBoundary: string | null;
      /** Each steer after the run has output starts a segment at this index into `entries`. */
      steerSegments: Array<{ startIndex: number; steer: ThreadFeedEntry }>;
    }
  >();
  let runlessKey: RunId | null = null;
  let responseKey: RunId | null = null;
  let pendingUserBoundary: string | null = null;
  for (const [index, entry] of feed.entries()) {
    if (entry.type === "message" && entry.message.role === "user") {
      const steerGroup =
        isSteerMessage(entry.message) && entry.message.runId != null
          ? groupsByRunId.get(entry.message.runId)
          : undefined;
      if (steerGroup && steerGroup.entries.length > 0) {
        // Back-to-back steers split once, after the last of them.
        if (steerGroup.steerSegments.at(-1)?.startIndex === steerGroup.entries.length) {
          steerGroup.steerSegments.pop();
        }
        steerGroup.steerSegments.push({ startIndex: steerGroup.entries.length, steer: entry });
      }
      pendingUserBoundary = entry.message.createdAt;
      runlessKey = entry.message.runId == null ? RunId.make(`runless:${entry.id}`) : null;
      responseKey = entry.message.runId ?? runlessKey;
      continue;
    }
    const ownRunId = feedEntryFoldRunId(entry, runlessKey);
    if (!ownRunId) continue;
    // Resumed subagents keep their original turn position and fold, leaving later run folds under their own prompts.
    const runId =
      responseKey !== null && (promptIndexByRunId.get(ownRunId) ?? -1) > index
        ? responseKey
        : ownRunId;
    let group = groupsByRunId.get(runId);
    if (!group) {
      group = { entries: [], startBoundary: pendingUserBoundary, steerSegments: [] };
      pendingUserBoundary = null;
      groupsByRunId.set(runId, group);
    }
    group.entries.push(entry);
    if (entry.type === "message") {
      terminalAssistantMessageIdByRun.set(runId, entry.id);
    }
    if (entry.type !== "activity-group") continue;
    for (const activity of entry.activities) {
      const item = activity.projectedItem.item;
      if (item.type === "run_interrupt_result") interruptedRunIds.add(runId);
      if (
        runId === runlessKey &&
        item.type === "error" &&
        item.status === "failed" &&
        item.parentItemId === null
      ) {
        failedRunIds.add(runId);
      }
    }
  }

  const activeRunId = unsettledRunId(latestRun);
  const foldsByAnchorId = new Map<string, ThreadFeedRunFold>();
  for (const [runId, group] of groupsByRunId) {
    if (
      runId === activeRunId ||
      (runlessWorkActive && runId === runlessKey) ||
      interruptedRunIds.has(runId) ||
      failedRunIds.has(runId) ||
      group.entries.some((entry) => entry.type === "message" && entry.message.streaming)
    ) {
      continue;
    }
    const terminalAssistantId = terminalAssistantMessageIdByRun.get(runId);
    // Folded dividers lose their place in the turn, so only the latest stays visible.
    const visibleCompactionId = group.entries.findLast(
      (entry) => entry.type === "activity-group" && isContextCompactionActivityGroup(entry),
    )?.id;
    const hiddenEntryIds = new Set(
      group.entries
        .filter(
          (entry) =>
            entry.id !== terminalAssistantId &&
            !trailingAssistantIds.has(entry.id) &&
            !(entry.type === "message" && retainedAnswerIds.has(entry.message.id)) &&
            entry.type !== "html-render" &&
            entry.type !== "sent-message" &&
            entry.type !== "mcp-app" &&
            entry.id !== visibleCompactionId &&
            !(
              entry.type === "activity-group" &&
              entry.activities.some(
                (activity) =>
                  activity.prominent ||
                  activity.workEntry.questionAnswer !== undefined ||
                  activity.projectedItem.item.type === "notification" ||
                  activity.projectedItem.item.type === "handoff" ||
                  // A child still working outlives its settled launching run;
                  // its group stays visible while any member is live.
                  isLiveSubagentTurnItem(activity.projectedItem.item),
              )
            ),
        )
        .map((entry) => entry.id),
    );
    const firstEntry = group.entries[0];
    const lastEntry = group.entries.at(-1);
    if (!firstEntry || !lastEntry) continue;
    const hidesNonCompactionWork = (entries: ReadonlyArray<ThreadFeedEntry>) =>
      entries.some(
        (entry) =>
          hiddenEntryIds.has(entry.id) &&
          !(entry.type === "activity-group" && isContextCompactionActivityGroup(entry)),
      );
    if (!hidesNonCompactionWork(group.entries)) continue;
    const terminalEntry = terminalAssistantId
      ? group.entries.find((entry) => entry.id === terminalAssistantId)
      : null;
    const latestRunMatches = latestRun?.runId === runId;
    const lastEntryEnd =
      lastEntry.type === "message" ? lastEntry.message.updatedAt : lastEntry.createdAt;
    const times = latestRunMatches ? latestRun : runTimes?.get(runId);
    const elapsedMs =
      times?.startedAt && times.completedAt
        ? computeElapsedMs(times.startedAt, times.completedAt)
        : computeElapsedMs(
            group.startBoundary ?? firstEntry.createdAt,
            maxIsoTimestamp(
              terminalEntry?.type === "message" ? terminalEntry.message.updatedAt : null,
              lastEntryEnd,
            ) ?? lastEntryEnd,
          );
    const duration = elapsedMs === null ? null : formatDuration(elapsedMs);
    const label =
      cutShortRunLabel(latestRunMatches ? latestRun : null, elapsedMs) ??
      (duration
        ? group.entries.some(feedEntryWaitsForUser)
          ? `Worked, ${duration} in total`
          : `Worked for ${duration}`
        : "Worked");
    // The top row keeps the whole turn's time. Work after a steer folds under
    // its own row below that steer, keyed apart so each segment opens alone.
    const segments = [
      {
        runId,
        entries: group.entries.slice(0, group.steerSegments[0]?.startIndex),
        label,
      },
      ...group.steerSegments.map(({ startIndex, steer }, index) => {
        const entries = group.entries.slice(startIndex, group.steerSegments[index + 1]?.startIndex);
        const segmentMs = computeElapsedMs(
          steer.createdAt,
          entries
            .map((entry) => (entry.type === "message" ? entry.message.updatedAt : entry.createdAt))
            .reduce<string | null>(maxIsoTimestamp, null) ?? steer.createdAt,
        );
        return {
          runId: steerFoldRunId(runId, steer.id),
          entries,
          label:
            segmentMs === null
              ? "Continued"
              : entries.some(feedEntryWaitsForUser)
                ? `Continued, ${formatDuration(segmentMs)} in total`
                : `Continued for ${formatDuration(segmentMs)}`,
        };
      }),
    ];
    for (const segment of segments) {
      const firstHiddenEntry = segment.entries.find((entry) => hiddenEntryIds.has(entry.id));
      if (!firstHiddenEntry || !hidesNonCompactionWork(segment.entries)) continue;
      const deferredWorkItemIds = segment.entries.flatMap((entry) =>
        entry.type === "activity-group"
          ? entry.activities.flatMap((activity) =>
              activity.projectedItem.item.deferredWork
                ? [String(activity.projectedItem.sourceItemId)]
                : [],
            )
          : [],
      );
      foldsByAnchorId.set(firstHiddenEntry.id, {
        ...(deferredWorkItemIds.length > 0 ? { deferredWorkItemIds } : {}),
        runId: segment.runId,
        createdAt: firstHiddenEntry.createdAt,
        hiddenEntryIds: new Set(
          segment.entries.flatMap((entry) => (hiddenEntryIds.has(entry.id) ? [entry.id] : [])),
        ),
        label: segment.label,
      });
    }
  }
  const covered = new Set(
    [...foldsByAnchorId.values()].flatMap((fold) => [...fold.hiddenEntryIds]),
  );
  for (const entry of feed) {
    if (entry.type !== "activity-group" || covered.has(entry.id)) continue;
    const deferredWorkItemIds = entry.activities.flatMap((activity) =>
      activity.projectedItem.item.deferredWork ? [String(activity.projectedItem.sourceItemId)] : [],
    );
    if (deferredWorkItemIds.length === 0) continue;
    foldsByAnchorId.set(entry.id, {
      runId: RunId.make(`deferred-work:${entry.id}`),
      createdAt: entry.createdAt,
      hiddenEntryIds: new Set([entry.id]),
      label: "Earlier work",
      deferredWorkItemIds,
    });
  }
  return foldsByAnchorId;
}

const supersededReasoningGroups = new WeakMap<ThreadFeedActivityGroup, ThreadFeedActivityGroup>();
const trailingReasoningGroups = new WeakMap<ThreadFeedActivityGroup, ThreadFeedActivityGroup>();

function settleSupersededReasoning(
  entry: Exclude<
    ThreadFeedEntry,
    { readonly type: "run-fold" | "work-toggle" | "thinking" | "viewed-images" }
  >,
  tail: boolean,
) {
  if (entry.type !== "activity-group") return entry;
  const cache = tail ? trailingReasoningGroups : supersededReasoningGroups;
  const cached = cache.get(entry);
  if (cached) return cached;
  const activities = entry.activities.map((activity, index) =>
    activity.workEntry.itemType === "reasoning" &&
    activity.lifecycleStatus === "inProgress" &&
    (!tail || index < entry.activities.length - 1)
      ? {
          ...activity,
          lifecycleStatus: "completed" as const,
          status: "success" as const,
          workEntry: { ...activity.workEntry, toolLifecycleStatus: "completed" as const },
        }
      : activity,
  );
  const settled = activities.some((activity, index) => activity !== entry.activities[index])
    ? { ...entry, activities }
    : entry;
  cache.set(entry, settled);
  return settled;
}

interface ThreadFeedPresentationBuild {
  readonly feed: ReadonlyArray<ThreadFeedEntry>;
  readonly latestRun: ThreadFeedLatestRun | null;
  readonly expandedRunIds: ReadonlySet<RunId>;
  readonly expandedWorkGroupIds: ReadonlySet<string>;
  readonly activeWorkStartedAt: string | null;
  readonly runlessWorkActive: boolean;
  readonly display: ThreadFeedDisplay;
  readonly rows: ReadonlyArray<ThreadFeedEntry>;
  /** Feed entry `entry` is a user message whose rows start at `rowsLength`. */
  readonly restarts: ReadonlyArray<{ readonly entry: number; readonly rowsLength: number }>;
  /** Where each run's entries begin, so a reused prefix never shares a run with the rest. */
  readonly firstEntryByRun: ReadonlyMap<RunId, number>;
}

function latestRunsEqual(left: ThreadFeedLatestRun | null, right: ThreadFeedLatestRun | null) {
  return (
    left === right ||
    (left !== null &&
      right !== null &&
      left.runId === right.runId &&
      left.status === right.status &&
      left.startedAt === right.startedAt &&
      left.completedAt === right.completedAt &&
      left.turnEnded === right.turnEnded &&
      left.cutShortBy === right.cutShortBy &&
      left.providerStartingLabel === right.providerStartingLabel)
  );
}

function feedEntryRunId(entry: ThreadFeedEntry): RunId | null {
  return entry.type === "message" ? (entry.message.runId ?? null) : entry.runId;
}

function isUserMessageEntry(entry: ThreadFeedEntry | undefined): boolean {
  return entry?.type === "message" && entry.message.role === "user";
}

/**
 * A user message starts every fold and is never hidden or grouped, so the
 * rows before it depend only on the entries before it, their runs, and the
 * shared inputs. Returns the user message entry to restart from, or null to
 * present the whole feed.
 */
function presentationRestart(
  previous: ThreadFeedPresentationBuild | null,
  feed: ReadonlyArray<ThreadFeedEntry>,
  latestRun: ThreadFeedLatestRun | null,
  expandedRunIds: ReadonlySet<RunId>,
  expandedWorkGroupIds: ReadonlySet<string>,
  activeWorkStartedAt: string | null,
  runlessWorkActive: boolean,
  display: ThreadFeedDisplay,
): { readonly entry: number; readonly rowsLength: number; readonly index: number } | null {
  if (
    previous === null ||
    !latestRunsEqual(previous.latestRun, latestRun) ||
    previous.activeWorkStartedAt !== activeWorkStartedAt ||
    previous.runlessWorkActive !== runlessWorkActive ||
    previous.display.toolCallVisibility !== display.toolCallVisibility ||
    previous.display.revealedMessageId !== display.revealedMessageId ||
    previous.display.trackedAnswers !== display.trackedAnswers ||
    !sameFinishedRunTimes(previous.display.runTimes, display.runTimes) ||
    previous.display.inlineAnswerPassages !== display.inlineAnswerPassages ||
    !setsEqual(
      previous.display.questionCardIds ?? NO_QUESTION_CARD_IDS,
      display.questionCardIds ?? NO_QUESTION_CARD_IDS,
    ) ||
    !setsEqual(previous.expandedRunIds, expandedRunIds) ||
    !setsEqual(previous.expandedWorkGroupIds, expandedWorkGroupIds)
  ) {
    return null;
  }
  const firstChanged = firstChangedIndex(previous.feed, feed);
  let index = previous.restarts.length - 1;
  while (index >= 0 && previous.restarts[index]!.entry > firstChanged) index -= 1;
  const restart = previous.restarts[index];
  if (restart === undefined || !isUserMessageEntry(feed[restart.entry])) return null;
  for (let entryIndex = restart.entry; entryIndex < feed.length; entryIndex += 1) {
    const runId = feedEntryRunId(feed[entryIndex]!);
    const firstEntry = runId === null ? undefined : previous.firstEntryByRun.get(runId);
    if (firstEntry !== undefined && firstEntry < restart.entry) return null;
  }
  return { ...restart, index };
}

const visibleActivityGroups = new WeakMap<
  ThreadFeedActivityGroup,
  { readonly visibility: ToolCallVisibility; readonly group: ThreadFeedActivityGroup | null }
>();

function zenKeepsActivity(activity: ThreadFeedActivity): boolean {
  const item = activity.projectedItem.item;
  return (
    activity.prominent ||
    activity.workEntry.questionAnswer !== undefined ||
    item.type === "compaction" ||
    item.type === "handoff" ||
    item.type === "notification" ||
    (item.type === "error" && item.status !== "completed")
  );
}

function activityGroupForVisibility(
  entry: ThreadFeedActivityGroup,
  visibility: ToolCallVisibility,
): ThreadFeedActivityGroup | null {
  const cached = visibleActivityGroups.get(entry);
  if (cached?.visibility === visibility) return cached.group;
  const activities = entry.activities.filter((activity) =>
    visibility === "zen"
      ? zenKeepsActivity(activity)
      : !workEntryHiddenByToolCallVisibility(activity.workEntry, visibility),
  );
  const group =
    activities.length === 0
      ? null
      : activities.length === entry.activities.length
        ? entry
        : { ...entry, activities };
  visibleActivityGroups.set(entry, { visibility, group });
  return group;
}

function isSteerMessage(message: ThreadFeedMessage): boolean {
  return (
    message.role === "user" &&
    (message.inputIntent === "steer" || message.inputIntent === "promoted_queued_to_steer")
  );
}

function startsResponse(entry: ThreadFeedEntry): boolean {
  return (
    (entry.type === "message" && entry.message.role === "user" && !isSteerMessage(entry.message)) ||
    (entry.type === "activity-group" &&
      entry.activities.some((activity) => activity.projectedItem.item.type === "notification"))
  );
}

function zenAnswerMessageIds(
  feed: ReadonlyArray<ThreadFeedEntry>,
  start: number,
  answering: boolean,
  answeringRunId: RunId | null,
): ReadonlySet<MessageId> {
  const replies: Array<{ readonly message: ThreadFeedMessage; readonly index: number }> = [];
  const lastReplyByResponse = new Map<string, MessageId>();
  const keptAnswers = new Set(finalAnswerIds(feed));
  let userMessages = 0;
  let awaitingReply = false;
  let candidate: MessageId | null = null;
  let answeringFrom = answering ? start : feed.length;
  for (let index = start; index < feed.length; index += 1) {
    const entry = feed[index]!;
    if (
      entry.type === "activity-group" &&
      entry.activities.every((activity) => activity.workEntry.itemType === "reasoning")
    ) {
      continue;
    }
    const reply =
      entry.type === "message" && entry.message.role === "assistant" ? entry.message : null;
    if (candidate !== null && reply !== null) keptAnswers.add(candidate);
    candidate = null;
    if (answering && startsResponse(entry)) answeringFrom = index + 1;
    if (entry.type === "message" && entry.message.role === "user") {
      userMessages += 1;
      awaitingReply = isSteerMessage(entry.message);
    } else if (reply !== null) {
      replies.push({ message: reply, index });
      lastReplyByResponse.set(reply.runId ?? `runless:${userMessages}`, reply.id);
      if (awaitingReply) {
        candidate = reply.id;
        awaitingReply = false;
      }
    }
  }
  const terminal = new Set(lastReplyByResponse.values());
  return new Set(
    replies
      .filter(
        ({ message, index }) =>
          keptAnswers.has(message.id) ||
          (terminal.has(message.id) &&
            index < answeringFrom &&
            (answeringRunId === null || message.runId !== answeringRunId)),
      )
      .map(({ message }) => message.id),
  );
}

function liveAnswerPreview(feed: ReadonlyArray<ThreadFeedEntry>): string | null {
  for (let index = feed.length - 1; index >= 0; index -= 1) {
    const entry = feed[index]!;
    if (startsResponse(entry)) return null;
    const texts =
      entry.type === "message"
        ? entry.message.role === "assistant"
          ? [entry.message.text]
          : []
        : entry.type === "activity-group"
          ? entry.activities
              .filter((activity) => activity.workEntry.itemType === "reasoning")
              .map((activity) => activity.workEntry.detail ?? "")
          : [];
    for (let textIndex = texts.length - 1; textIndex >= 0; textIndex -= 1) {
      const line = compactWorkEntryText(liveThoughtLine(texts[textIndex]!));
      if (line !== "") return line;
    }
  }
  return null;
}

export interface ThreadFeedDisplay {
  readonly toolCallVisibility: ToolCallVisibility;
  readonly revealedMessageId: string | null;
  readonly questionCardIds?: ReadonlySet<string>;
  /** A run missing here is timed by its messages. */
  readonly runTimes?: FinishedRunTimes;
  readonly inlineAnswerPassages?: boolean;
  readonly trackedAnswers?: {
    readonly threadId: ThreadId;
    readonly asks: ReadonlyMap<string, TrackedAsk>;
  };
}

function savedAnswerReply(
  entry: ThreadFeedActivityGroup,
  records: NonNullable<ThreadFeedDisplay["trackedAnswers"]>,
): Extract<ThreadFeedEntry, { type: "tracked-answer" }> | undefined {
  const [activity] = entry.activities;
  if (entry.activities.length !== 1 || activity?.projectedItem.sourceThreadId !== records.threadId)
    return undefined;
  const ref = itemTrackedAnswer(activity.projectedItem.item);
  if (ref === undefined) return undefined;
  const ask = records.asks.get(ref.id);
  // A rollback can free a revision number for reuse in a different run.
  const answer = ask?.answers.find(
    (candidate) =>
      candidate.n === ref.n &&
      (candidate.runId === null || entry.runId === null || candidate.runId === entry.runId),
  );
  if (ask && answer)
    return {
      type: "tracked-answer",
      id: entry.id,
      createdAt: entry.createdAt,
      runId: entry.runId,
      ask,
      answer,
    };
}

function placeTrackedAnswerPassages(
  rows: ThreadFeedEntry[],
  start: number,
  threadId: ThreadId,
  activeRunId: RunId | null,
) {
  const answers = new Map<
    string,
    { index: number; row: Extract<ThreadFeedEntry, { type: "tracked-answer" }> }
  >();
  for (let index = start; index < rows.length; index += 1) {
    const row = rows[index]!;
    if (row.type === "tracked-answer" && row.runId !== null && row.runId === row.answer.runId) {
      answers.set(`${row.ask.id}:${row.answer.n}`, { index, row });
    }
  }
  if (answers.size === 0) return;

  const seenRuns = new Set<RunId>();
  const messages = new Map<
    string,
    {
      index: number;
      row: Extract<ThreadFeedEntry, { type: "message" }>;
      passages: AnswerPassage[];
    }
  >();
  for (let index = rows.length - 1; index >= start; index -= 1) {
    const row = rows[index]!;
    if (
      row.type === "message" &&
      row.message.role === "assistant" &&
      row.message.sourceThreadId === threadId &&
      row.message.visibility === "local"
    ) {
      const { runId, projectedItem } = row.message;
      if (!runId || runId === activeRunId) continue;
      const terminal = !seenRuns.has(runId);
      seenRuns.add(runId);
      const item = projectedItem?.item;
      if (
        item?.type !== "assistant_message" ||
        item.status !== "completed" ||
        row.message.streaming
      )
        continue;
      if (item.phase === undefined ? !terminal : item.phase !== "final_answer") continue;
      messages.set(row.id, { index, row, passages: [] });
    }
  }
  const matches = matchAnswerPassages(
    [...messages.values()].map(
      ({
        row: {
          id,
          message: { runId, text },
        },
      }) => ({ id, runId, text }),
    ),
    [...answers.values()].map(({ row }) => ({ ...row.answer, id: row.ask.id })),
  );
  for (const match of matches) messages.get(match.messageId)?.passages.push(match);
  for (const { index, row, passages } of messages.values()) {
    if (row.message.streaming || passages.length === 0) continue;
    const ends = answerPassageParagraphEnds(row.message.text, passages);
    const answerPassages = [...ends].flatMap(([passage, paragraphEnd]) => {
      const saved = answers.get(`${passage.id}:${passage.n}`)!;
      rows[saved.index] = { ...saved.row, placedInline: true };
      return [{ ask: saved.row.ask, answer: saved.row.answer, paragraphEnd }];
    });
    if (answerPassages.length > 0) rows[index] = { ...row, answerPassages };
  }
}

const NO_QUESTION_CARD_IDS: ReadonlySet<string> = new Set();

const DEFAULT_THREAD_FEED_DISPLAY: ThreadFeedDisplay = {
  toolCallVisibility: "showAll",
  revealedMessageId: null,
};

export function deriveThreadFeedPresentation(
  feed: ReadonlyArray<ThreadFeedEntry>,
  latestRun: ThreadFeedLatestRun | null,
  expandedRunIds: ReadonlySet<RunId>,
  expandedWorkGroupIds: ReadonlySet<string> = new Set(),
  activeWorkStartedAt: string | null = null,
  runlessWorkActive = false,
  cache?: ThreadFeedCache,
  display: ThreadFeedDisplay = DEFAULT_THREAD_FEED_DISPLAY,
): ThreadFeedEntry[] {
  const previous = cache?.presentation ?? null;
  const restart = presentationRestart(
    previous,
    feed,
    latestRun,
    expandedRunIds,
    expandedWorkGroupIds,
    activeWorkStartedAt,
    runlessWorkActive,
    display,
  );
  const start = restart?.entry ?? 0;
  const result: ThreadFeedEntry[] =
    restart === null ? [] : previous!.rows.slice(0, restart.rowsLength);
  const restarts = restart === null ? [] : previous!.restarts.slice(0, restart.index);
  const firstEntryByRun = new Map<RunId, number>();
  if (restart !== null) {
    for (const [runId, entry] of previous!.firstEntryByRun) {
      if (entry < start) firstEntryByRun.set(runId, entry);
    }
  }
  const tailStart = result.length;
  const lastEntryByRun = new Map<RunId, number>();
  const seenAnswers = new Set(
    result.flatMap((row) => (row.type === "tracked-answer" ? [row.answer] : [])),
  );

  const retainedFeed: Array<
    Exclude<
      ThreadFeedEntry,
      { readonly type: "run-fold" | "work-toggle" | "thinking" | "viewed-images" }
    >
  > = [];
  const retainedFeedIndices: number[] = [];
  const { toolCallVisibility, revealedMessageId } = display;
  const isWorking = activeWorkStartedAt !== null && latestRun?.status !== "preparing";
  const activeRunId = unsettledRunId(latestRun);
  const zen = toolCallVisibility === "zen";
  const answering = isWorking && latestRun?.turnEnded !== true;
  const zenAnswerIds = zen
    ? zenAnswerMessageIds(feed, start, answering, answering ? activeRunId : null)
    : null;
  for (let index = start; index < feed.length; index += 1) {
    let entry = feed[index]!;
    if (
      entry.type === "run-fold" ||
      entry.type === "work-toggle" ||
      entry.type === "thinking" ||
      entry.type === "viewed-images"
    )
      continue;
    const runId = feedEntryRunId(entry);
    if (runId !== null) {
      if (!firstEntryByRun.has(runId)) firstEntryByRun.set(runId, index);
      lastEntryByRun.set(runId, index);
    }
    if (entry.type === "activity-group" && display.trackedAnswers !== undefined) {
      const reply = savedAnswerReply(entry, display.trackedAnswers);
      if (reply !== undefined) {
        if (seenAnswers.has(reply.answer)) continue;
        seenAnswers.add(reply.answer);
        entry = reply;
      }
    }
    if (entry.type === "activity-group" && toolCallVisibility !== "showAll") {
      const shown = activityGroupForVisibility(entry, toolCallVisibility);
      if (shown === null) continue;
      entry = shown;
    } else if (
      zenAnswerIds !== null &&
      entry.type === "message" &&
      entry.message.role === "assistant" &&
      entry.message.id !== revealedMessageId &&
      !zenAnswerIds.has(entry.message.id)
    ) {
      continue;
    }
    retainedFeed.push(entry);
    retainedFeedIndices.push(index);
  }
  const sourceFeed = retainedFeed.map((entry, index) =>
    settleSupersededReasoning(entry, index === retainedFeed.length - 1),
  );
  const failedRunIds = failedFeedRunIds(sourceFeed, latestRun);
  const activeTailGroup = sourceFeed.at(-1);
  // A bare `/compact` turn is the compaction itself: its compaction row stands in for the prompt
  // and the live activity row. An answered "compact before continuing?" question folds into the
  // compaction it asked for.
  const compactionCommandRunIds = new Set<RunId>();
  const compactionItemRunIds = new Set<RunId>();
  for (const entry of feed) {
    if (
      entry.type === "message" &&
      entry.message.runId !== null &&
      isCompactionCommandMessage(entry.message)
    ) {
      compactionCommandRunIds.add(entry.message.runId);
    } else if (
      entry.type === "activity-group" &&
      entry.runId !== null &&
      isContextCompactionActivityGroup(entry)
    ) {
      compactionItemRunIds.add(entry.runId);
    }
  }
  const foldsByAnchorId = zen
    ? new Map<string, ThreadFeedRunFold>()
    : deriveThreadFeedRunFolds(
        sourceFeed,
        latestRun,
        isWorking && runlessWorkActive,
        failedRunIds,
        deriveTrailingAssistantEntryIds(
          feed,
          start,
          display.questionCardIds ?? NO_QUESTION_CARD_IDS,
        ),
        display.runTimes,
      );
  const collapsedEntryIds = new Set<string>();
  for (const fold of foldsByAnchorId.values()) {
    if (!expandedRunIds.has(fold.runId)) {
      for (const entryId of fold.hiddenEntryIds) collapsedEntryIds.add(entryId);
    }
  }
  for (let sourceIndex = 0; sourceIndex < sourceFeed.length; sourceIndex += 1) {
    const entry = sourceFeed[sourceIndex]!;
    const feedIndex = retainedFeedIndices[sourceIndex]!;
    if (isUserMessageEntry(entry)) {
      restarts.push({ entry: feedIndex, rowsLength: result.length });
    }
    const isActiveTailGroup =
      isWorking &&
      (activeRunId !== null || runlessWorkActive) &&
      entry.type === "activity-group" &&
      activeTailGroup?.type === "activity-group" &&
      activeTailGroup.id === entry.id &&
      entry.runId === activeRunId;
    const fold = foldsByAnchorId.get(entry.id);
    if (fold) {
      const expanded = expandedRunIds.has(fold.runId);
      let row = runFoldRowsCache.get(entry);
      if (
        !row ||
        row.runId !== fold.runId ||
        row.createdAt !== fold.createdAt ||
        row.label !== fold.label ||
        row.expanded !== expanded ||
        row.deferredWorkItemIds?.join("|") !== fold.deferredWorkItemIds?.join("|")
      ) {
        row = {
          type: "run-fold",
          id: `run-fold:${fold.runId}`,
          ...(fold.deferredWorkItemIds ? { deferredWorkItemIds: fold.deferredWorkItemIds } : {}),
          createdAt: fold.createdAt,
          runId: fold.runId,
          label: fold.label,
          expanded,
        };
        runFoldRowsCache.set(entry, row);
      }
      result.push(row);
    }
    if (
      (entry.type === "message" &&
        entry.message.runId !== null &&
        compactionItemRunIds.has(entry.message.runId) &&
        isCompactionCommandMessage(entry.message)) ||
      (entry.type === "activity-group" &&
        entry.runId !== null &&
        compactionItemRunIds.has(entry.runId) &&
        isResumeCompactionAnswerGroup(entry))
    ) {
      continue;
    }
    if (!collapsedEntryIds.has(entry.id)) {
      if (
        entry.type === "activity-group" &&
        entry.runId !== null &&
        failedRunIds.has(entry.runId)
      ) {
        let rows = failedActivityGroupsCache.get(entry);
        if (!rows) {
          rows =
            entry.activities.length === 1
              ? [entry]
              : entry.activities.map((activity) => ({
                  type: "activity-group" as const,
                  id: activity.id,
                  createdAt: activity.createdAt,
                  runId: activity.runId,
                  activities: [activity],
                }));
          failedActivityGroupsCache.set(entry, rows);
        }
        result.push(...rows);
        continue;
      }
      appendPresentedFeedEntry(
        result,
        entry,
        expandedWorkGroupIds,
        activeRunId,
        isWorking,
        isActiveTailGroup,
      );
    }
  }
  if (
    isWorking &&
    activeWorkStartedAt !== null &&
    latestRun?.turnEnded !== true &&
    (activeRunId === null || !compactionCommandRunIds.has(activeRunId)) &&
    !result.some(
      (row) =>
        (row.type === "work-toggle" && row.shimmer) ||
        (row.type === "activity-group" &&
          (row.activities.some((activity) => activity.live) ||
            (isContextCompactionActivityGroup(row) &&
              row.runId === activeRunId &&
              row.activities[0]?.projectedItem.item.status === "running"))),
    )
  ) {
    const waitingOn = activeRunId === null ? 0 : runningSubagentsAtRunTail(feed, activeRunId);
    result.push(
      thinkingRow(
        activeWorkStartedAt,
        activeRunId,
        waitingOn > 0 ? waitingOnSubagentsLabel(waitingOn) : zen ? liveAnswerPreview(feed) : null,
        latestRun?.providerStartingLabel,
      ),
    );
  }
  const checkpointByRunId = new Map<RunId, ThreadCheckpointSummary>();
  for (const entry of sourceFeed) {
    if (entry.type === "message" && entry.message.checkpointSummary) {
      checkpointByRunId.set(entry.message.checkpointSummary.runId, entry.message.checkpointSummary);
    }
  }
  const workRowByRunId = new Map<RunId, number>();
  for (let index = tailStart; index < result.length; index += 1) {
    const row = result[index]!;
    if (
      (row.type === "run-fold" || row.type === "work-toggle") &&
      row.runId !== null &&
      checkpointByRunId.has(row.runId) &&
      (row.type === "run-fold" || !workRowByRunId.has(row.runId))
    ) {
      workRowByRunId.set(row.runId, index);
    }
  }
  for (const [runId, index] of workRowByRunId) {
    result[index] = { ...result[index]!, checkpointSummary: checkpointByRunId.get(runId)! };
  }
  for (let index = tailStart; index < result.length; index += 1) {
    const row = result[index]!;
    if (
      row.type !== "message" ||
      !row.message.checkpointSummary ||
      !workRowByRunId.has(row.message.checkpointSummary.runId)
    )
      continue;
    const message = { ...row.message };
    delete message.checkpointSummary;
    result[index] = { ...row, message };
  }
  // Reused rows are final: the user message after them never continues a work log.
  for (let index = tailStart; index < result.length; index += 1) {
    const row = result[index]!;
    if (!isWorkLogFeedRow(row) || !isWorkLogFeedRow(result[index + 1])) continue;
    let continued = continuedWorkLogRows.get(row);
    if (!continued) {
      continued = { ...row, continuesWorkLog: true };
      continuedWorkLogRows.set(row, continued);
    }
    result[index] = continued;
  }
  // A run that crosses a user message made the rows before it from entries
  // after it, so a later build cannot restart there even once those entries
  // are gone. Only runs of this build's own entries can cross its restarts.
  const crossings = Array.from({ length: feed.length - start + 1 }, () => 0);
  for (const [runId, last] of lastEntryByRun) {
    const first = firstEntryByRun.get(runId)!;
    if (first >= last) continue;
    crossings[first - start + 1]! += 1;
    crossings[last - start + 1]! -= 1;
  }
  let crossingRuns = 0;
  let crossingIndex = 0;
  const cleanRestarts = restarts.filter((candidate) => {
    if (candidate.entry < start) return true;
    while (crossingIndex <= candidate.entry - start) {
      crossingRuns += crossings[crossingIndex]!;
      crossingIndex += 1;
    }
    return crossingRuns === 0;
  });
  const inlineAnswers = display.inlineAnswerPassages ? display.trackedAnswers : undefined;
  const unplaced: ThreadFeedEntry[] = [];
  if (inlineAnswers) {
    // Some providers omit the tool call. Keep synthetic rows outside the cached fold offsets.
    const originalLength = result.length;
    for (const ask of inlineAnswers.asks.values()) {
      const answer = ask.answers.at(-1);
      if (!answer?.runId || seenAnswers.has(answer) || !firstEntryByRun.has(answer.runId)) continue;
      if (ask.state !== "answered" && ask.state !== "owed" && ask.state !== "closed") continue;
      if (
        firstEntryByRun.get(answer.runId)! < start &&
        result.some(
          (row) =>
            row.type === "message" &&
            row.answerPassages?.some((passage) => passage.answer === answer),
        )
      )
        continue;
      result.push({
        type: "tracked-answer",
        id: `tracked-answer-fallback:${ask.id}`,
        createdAt: answer.answeredAt,
        runId: answer.runId,
        ask,
        answer,
      });
    }
    placeTrackedAnswerPassages(
      result,
      tailStart,
      inlineAnswers.threadId,
      answering ? activeRunId : null,
    );
    for (const row of result.splice(originalLength)) {
      if (row.type === "tracked-answer" && !row.placedInline) unplaced.push(row);
    }
  }
  if (cache) {
    cache.presentation = {
      feed,
      latestRun,
      expandedRunIds,
      expandedWorkGroupIds,
      activeWorkStartedAt,
      runlessWorkActive,
      display,
      rows: result,
      restarts: cleanRestarts,
      firstEntryByRun,
    };
  }
  // Keep the saved rows in the cache so prefix lengths and revision deduplication stay valid.
  return inlineAnswers
    ? unplaced.concat(result.filter((row) => row.type !== "tracked-answer" || !row.placedInline))
    : result;
}

const continuedWorkLogRows = new WeakMap<ThreadFeedEntry, ThreadFeedEntry>();

function isWorkLogFeedRow(row: ThreadFeedEntry | undefined): boolean {
  return (
    row !== undefined &&
    (row.type === "work-toggle" ||
      row.type === "thinking" ||
      (row.type === "activity-group" &&
        !isContextCompactionActivityGroup(row) &&
        !isContextHandoffActivityGroup(row) &&
        row.activities.every(
          (activity) =>
            !activity.prominent &&
            activity.projectedItem.item.type !== "notification" &&
            activity.projectedItem.item.type !== "subagent",
        )))
  );
}

const LIVE_ACTIVITY_ROW_ID = "live-activity-row";

/** Reads the feed before tool visibility filters it, so hidden newer parent work still counts. */
function runningSubagentsAtRunTail(feed: ReadonlyArray<ThreadFeedEntry>, runId: RunId): number {
  let running = 0;
  for (let index = feed.length - 1; index >= 0; index -= 1) {
    const entry = feed[index]!;
    if (entry.type !== "activity-group" || entry.runId !== runId) break;
    const items = entry.activities.map((activity) => activity.projectedItem.item);
    if (items.some((item) => item.type !== "subagent")) break;
    running += items.filter(isLiveSubagentTurnItem).length;
  }
  return running;
}

function thinkingRow(
  createdAt: string,
  runId: RunId | null,
  label: string | null,
  providerStartingLabel: string | undefined,
) {
  if (
    cachedThinkingRow?.createdAt !== createdAt ||
    cachedThinkingRow.runId !== runId ||
    (cachedThinkingRow.label ?? null) !== label ||
    cachedThinkingRow.providerStartingLabel !== providerStartingLabel
  ) {
    cachedThinkingRow = {
      type: "thinking",
      id: LIVE_ACTIVITY_ROW_ID,
      createdAt,
      runId,
      ...(label === null ? {} : { label }),
      ...(providerStartingLabel === undefined ? {} : { providerStartingLabel }),
    };
  }
  return cachedThinkingRow;
}

function appendPresentedFeedEntry(
  result: ThreadFeedEntry[],
  entry: Exclude<
    ThreadFeedEntry,
    { readonly type: "run-fold" | "work-toggle" | "thinking" | "viewed-images" }
  >,
  expandedWorkGroupIds: ReadonlySet<string>,
  activeRunId: RunId | null,
  isWorking: boolean,
  activeTail: boolean,
): void {
  if (entry.type !== "activity-group") {
    result.push(entry);
    return;
  }
  if (
    isContextCompactionActivityGroup(entry) ||
    isContextHandoffActivityGroup(entry) ||
    isUserInputActivityGroup(entry) ||
    entry.activities[0]?.projectedItem.item.type === "subagent"
  ) {
    result.push(entry);
    return;
  }

  let cached = presentedActivityGroupsCache.get(entry);
  if (
    !cached ||
    cached.activeRunId !== activeRunId ||
    cached.isWorking !== isWorking ||
    cached.activeTail !== activeTail ||
    cached.rows.some(
      (row) => row.type === "work-toggle" && expandedWorkGroupIds.has(row.groupId) !== row.expanded,
    )
  ) {
    const rows: ThreadFeedEntry[] = [];
    appendActivityGroupRows(rows, entry, expandedWorkGroupIds, activeRunId, isWorking, activeTail);
    cached = { activeRunId, isWorking, activeTail, rows };
    presentedActivityGroupsCache.set(entry, cached);
  }
  for (const row of cached.rows) {
    result.push(row);
  }
}

function appendActivityGroupRows(
  result: ThreadFeedEntry[],
  entry: ThreadFeedActivityGroup,
  expandedWorkGroupIds: ReadonlySet<string>,
  activeRunId: RunId | null,
  isWorking: boolean,
  activeTail: boolean,
): void {
  const groupAnchorIdByActivityId = new Map<string, string>();
  let groupAnchorId: string | null = null;
  for (const activity of entry.activities) {
    const item = activity.projectedItem.item;
    if (activity.prominent || (item.type === "error" && item.status === "failed")) {
      groupAnchorId = null;
      continue;
    }
    groupAnchorId ??= activity.id;
    groupAnchorIdByActivityId.set(activity.id, groupAnchorId);
  }
  const activities = entry.activities.filter(
    (activity) =>
      threadFeedActivityIsVisible(activity) ||
      (isWorking && activity.lifecycleStatus === "inProgress" && activity.runId === activeRunId),
  );
  if (activities.length === 0) {
    return;
  }

  let groupableRun: ThreadFeedActivity[] = [];
  const flushGroupableRun = (isTrailingRun: boolean) => {
    if (groupableRun.length === 0) return;
    const groupId = `work-group:${groupAnchorIdByActivityId.get(groupableRun[0]!.id) ?? groupableRun[0]!.id}`;
    appendToolGroupRows(
      result,
      entry,
      groupableRun,
      groupId,
      expandedWorkGroupIds,
      activeRunId,
      isWorking,
      activeTail && isTrailingRun,
    );
    const paths = workEntriesViewedImagePaths(groupableRun.map((activity) => activity.workEntry));
    if (paths.length > 0) {
      result.push({
        type: "viewed-images",
        id: `${groupId}:viewed-images`,
        createdAt: groupableRun[0]!.createdAt,
        runId: groupableRun[0]!.runId,
        paths,
      });
    }
    groupableRun = [];
  };
  for (const activity of activities) {
    const item = activity.projectedItem.item;
    const severeProviderError = item.type === "error" && item.status === "failed";
    if (!activity.prominent && !severeProviderError && item.type !== "notification") {
      groupableRun.push(activity);
      continue;
    }
    flushGroupableRun(false);
    result.push({
      type: "activity-group",
      id: activity.id,
      createdAt: activity.createdAt,
      runId: activity.runId,
      activities: [activity],
    });
  }
  flushGroupableRun(true);
}

function appendToolGroupRows(
  result: ThreadFeedEntry[],
  sourceGroup: Extract<ThreadFeedEntry, { readonly type: "activity-group" }>,
  activities: ReadonlyArray<ThreadFeedActivity>,
  groupId: string,
  expandedWorkGroupIds: ReadonlySet<string>,
  activeRunId: RunId | null,
  isWorking: boolean,
  activeTail: boolean,
): void {
  const expanded = expandedWorkGroupIds.has(groupId);
  const latestActiveActivity = activities.findLast(
    (activity) =>
      isWorking && activity.lifecycleStatus === "inProgress" && activity.runId === activeRunId,
  );
  const active = latestActiveActivity !== undefined;
  const live = activeTail || active;
  const latestActivity = latestActiveActivity ?? activities.at(-1)!;
  const singleActivity = activities.length === 1 ? latestActivity : null;
  const groupSummary = summarizeToolGroup(activities.map((activity) => activity.workEntry));
  const latestThought =
    live && !expanded
      ? activities.findLast(
          (activity) =>
            activity.workEntry.itemType === "reasoning" &&
            (activity.workEntry.detail?.trim() ?? "") !== "",
        )?.workEntry.detail
      : undefined;
  const thought = latestThought ? compactWorkEntryText(liveThoughtLine(latestThought)) : "";
  const summary = live
    ? (expanded || thought) && latestActivity.workEntry.itemType === "reasoning"
      ? latestActivity.lifecycleStatus === "inProgress"
        ? "Thinking"
        : "Thought"
      : liveToolActivitySummary(latestActivity, active)
    : singleActivity !== null &&
        singleActivity.toolLike &&
        toolGroupAction(singleActivity.workEntry) !== "edit"
      ? singleToolCallLabel(singleActivity, expanded)
      : singleActivity !== null && !singleActivity.toolLike
        ? singleActivity.workEntry.label
        : groupSummary.summary;
  const id = `work-toggle:${groupId}`;
  // Lone calls replace the header and disclose directly; lone thoughts retain the header to show text on expansion.
  if (singleActivity !== null && singleActivity.workEntry.itemType !== "reasoning") {
    result.push({
      type: "activity-group",
      id,
      createdAt: singleActivity.createdAt,
      runId: singleActivity.runId,
      activities: [{ ...singleActivity, live: active, groupStandIn: { groupId, label: summary } }],
      // No trailing margin lets Thinking or a growing group replace the row without shifting the feed.
      continuesWorkLog: true,
    });
    return;
  }
  const primarySourceActivity = activities.find(
    (activity) => activity.workEntry.toolSource !== undefined,
  );
  const primarySourceKey = primarySourceActivity?.workEntry.toolSource?.key;
  const primarySourceIcon = primarySourceKey
    ? (activities.find(
        (activity) =>
          activity.workEntry.toolSource?.key === primarySourceKey &&
          activity.workEntry.toolIcon !== undefined,
      )?.workEntry.toolIcon ?? primarySourceActivity?.workEntry.toolSource?.icon)
    : undefined;
  const groupToolSurface =
    primarySourceActivity?.workEntry.toolSurface ??
    latestActivity.workEntry.toolSurface ??
    activities.findLast((activity) => activity.workEntry.toolSurface !== undefined)?.workEntry
      .toolSurface;
  const groupToolIcon =
    primarySourceIcon ??
    latestActivity.workEntry.toolIcon ??
    activities.findLast((activity) => activity.workEntry.toolIcon !== undefined)?.workEntry
      .toolIcon;
  const summaryToolIcon = live
    ? resolveWorkEntryToolPresentation(latestActivity.workEntry)?.icon
    : undefined;
  result.push({
    type: "work-toggle",
    id,
    createdAt: sourceGroup.createdAt,
    runId: sourceGroup.runId,
    groupId,
    hiddenCount: activities.length,
    expanded,
    summary,
    summaryKind: toolGroupSummaryKind(
      (live ? [latestActivity] : activities).map((activity) => activity.workEntry),
    ),
    ...(groupToolSurface ? { toolSurface: groupToolSurface } : {}),
    ...(groupToolIcon ? { toolIcon: groupToolIcon } : {}),
    ...(summaryToolIcon ? { summaryToolIcon } : {}),
    ...(thought ? { thought } : {}),
    hasFailure: (() => {
      const lastToolLike = activities.findLast((activity) => activity.toolLike);
      return (
        lastToolLike !== undefined && workEntryDisplayIndicatesToolFailure(lastToolLike.workEntry)
      );
    })(),
    live,
    shimmer: active,
  });
  if (!expanded) return;
  result.push({
    type: "activity-group",
    id: `work-details:${groupId}`,
    createdAt: activities[0]!.createdAt,
    runId: activities[0]!.runId,
    activities: activities.map((activity) => ({
      ...activity,
      groupedToolDetail: true,
      live:
        isWorking &&
        activity.id === latestActivity.id &&
        activity.lifecycleStatus === "inProgress" &&
        activity.runId === activeRunId,
    })),
  });
}

function liveToolActivitySummary(activity: ThreadFeedActivity, presentTense: boolean): string {
  const status = liveActivityToolStatus(activity.lifecycleStatus, presentTense);
  if (activity.workEntry.itemType === "reasoning") {
    return compactWorkEntryText(
      activity.workEntry.detail?.trim() || (status === "inProgress" ? "Thinking" : "Thought"),
    );
  }
  const presentation = resolveWorkEntryToolPresentation({
    ...activity.workEntry,
    toolLifecycleStatus: status,
  });
  if (presentation) return presentation.displayName;
  const command = activity.workEntry.command?.trim();
  if (command) {
    const program = commandProgramName(command);
    const verb =
      status === "inProgress"
        ? "Running"
        : status === "failed"
          ? "Failed"
          : status === "declined"
            ? "Declined"
            : status === "stopped"
              ? "Stopped"
              : "Ran";
    return `${verb} ${program ?? "command"}`;
  }
  return compactWorkEntryText(activity.detail ?? activity.summary);
}

/** An approval, question or secret, whose waiting time is not work. */
function feedEntryWaitsForUser(entry: ThreadFeedEntry): boolean {
  return (
    entry.type === "activity-group" &&
    entry.activities.some(({ projectedItem: { item } }) =>
      ["approval_request", "user_input_request", "secret_request"].includes(item.type),
    )
  );
}

interface ThreadFeedBuild {
  readonly rows: ReadonlyArray<OrchestrationV2ProjectedTurnItem>;
  readonly attempts: ReadonlyArray<OrchestrationV2RunAttempt> | undefined;
  readonly nodes: ReadonlyArray<OrchestrationV2CompactNode> | undefined;
  readonly checkpointSummaries: ReadonlyArray<ThreadCheckpointSummary> | undefined;
  readonly foldedAnswerRunIdByMessageId: ReadonlyMap<string, RunId | null>;
  readonly delegatedChildrenByRun: ReadonlyMap<RunId, ReadonlySet<string>>;
  readonly feed: ReadonlyArray<ThreadFeedEntry>;
  /** Grouping is empty before `row`: the rows before it produced `feed.slice(0, feedLength)`. */
  readonly restarts: ReadonlyArray<{ readonly row: number; readonly feedLength: number }>;
}

/**
 * Keep one cache per on-screen feed across renders to reuse unchanged prefixes during streaming.
 * Sharing it between threads would make their results evict each other.
 */
export interface ThreadFeedCache {
  feedBuild: ThreadFeedBuild | null;
  presentation: ThreadFeedPresentationBuild | null;
}

export function createThreadFeedCache(): ThreadFeedCache {
  return { feedBuild: null, presentation: null };
}

function setsEqual<T>(left: ReadonlySet<T>, right: ReadonlySet<T>): boolean {
  if (left.size !== right.size) return false;
  for (const value of left) if (!right.has(value)) return false;
  return true;
}

// Summaries are re-derived whenever messages change, including streamed text,
// so a new array often holds the same checkpoints.
function checkpointSummariesEqual(
  left: ReadonlyArray<ThreadCheckpointSummary> | undefined,
  right: ReadonlyArray<ThreadCheckpointSummary> | undefined,
): boolean {
  if (left === right) return true;
  if (left === undefined || right === undefined || left.length !== right.length) return false;
  return left.every((summary, index) => {
    const other = right[index]!;
    return (
      summary.checkpointId === other.checkpointId &&
      summary.scopeId === other.scopeId &&
      summary.runId === other.runId &&
      summary.checkpointTurnCount === other.checkpointTurnCount &&
      summary.checkpointRef === other.checkpointRef &&
      summary.completedAt === other.completedAt &&
      summary.status === other.status &&
      summary.files === other.files &&
      summary.assistantMessageId === other.assistantMessageId
    );
  });
}

function mapsEqual<K, V>(left: ReadonlyMap<K, V>, right: ReadonlyMap<K, V>): boolean {
  if (left.size !== right.size) return false;
  for (const [key, value] of left) {
    if (!right.has(key) || right.get(key) !== value) return false;
  }
  return true;
}

function setMapsEqual<K, V>(
  left: ReadonlyMap<K, ReadonlySet<V>>,
  right: ReadonlyMap<K, ReadonlySet<V>>,
): boolean {
  if (left.size !== right.size) return false;
  for (const [key, values] of left) {
    const other = right.get(key);
    if (other === undefined || !setsEqual(values, other)) return false;
  }
  return true;
}

/** Index of the first entry that differs, or the shorter length when one extends the other. */
function firstChangedIndex<T>(previous: ReadonlyArray<T>, next: ReadonlyArray<T>): number {
  const limit = Math.min(previous.length, next.length);
  let index = 0;
  while (index < limit && previous[index] === next[index]) index += 1;
  return index;
}

export function buildThreadFeed(
  visibleTurnItems: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
  options?: {
    readonly anchoredMessages?: ReadonlyArray<LocalThreadMessage>;
    readonly attempts?: ReadonlyArray<OrchestrationV2RunAttempt>;
    readonly nodes?: ReadonlyArray<OrchestrationV2CompactNode>;
    readonly checkpointSummaries?: ReadonlyArray<ThreadCheckpointSummary>;
    readonly cache?: ThreadFeedCache;
  },
): ThreadFeedEntry[] {
  const anchoredMessages = options?.anchoredMessages ?? [];
  const attemptByRootNodeId = new Map(
    (options?.attempts ?? []).map((attempt) => [attempt.rootNodeId, attempt] as const),
  );
  // An earlier page brings items without their nodes; a run's only attempt is still theirs.
  const onlyAttemptByRunId = new Map<RunId, OrchestrationV2RunAttempt | null>();
  for (const attempt of options?.attempts ?? []) {
    onlyAttemptByRunId.set(attempt.runId, onlyAttemptByRunId.has(attempt.runId) ? null : attempt);
  }
  const nodeById = new Map((options?.nodes ?? []).map((node) => [node.id, node] as const));
  const resolveAttemptId = (item: OrchestrationV2TurnItem): RunAttemptId | null => {
    if (item.nodeId === null || item.runId === null) return null;
    let nodeId: OrchestrationV2CompactNode["id"] | null = item.nodeId;
    const visited = new Set<OrchestrationV2CompactNode["id"]>();
    while (nodeId !== null && !visited.has(nodeId)) {
      visited.add(nodeId);
      const directAttempt = attemptByRootNodeId.get(nodeId);
      if (directAttempt?.runId === item.runId) return directAttempt.id;
      const node = nodeById.get(nodeId);
      if (node === undefined) return onlyAttemptByRunId.get(item.runId)?.id ?? null;
      const rootAttempt = attemptByRootNodeId.get(node.rootNodeId);
      if (rootAttempt?.runId === item.runId) return rootAttempt.id;
      nodeId = node.parentNodeId;
    }
    return null;
  };
  // Thread-wide facts that change rows anywhere in the feed. A cached prefix
  // is reused only while these match the build that produced it.
  // An answer that started a later run stays a normal message at that run's position.
  const foldedAnswerRunIdByMessageId = new Map<string, RunId | null>();
  const delegatedChildrenByRun = new Map<RunId, Set<string>>();
  for (const { item } of visibleTurnItems) {
    if (item.type === "user_input_request" && item.questionAnswer) {
      foldedAnswerRunIdByMessageId.set(`async-answer:${item.questionAnswer.requestId}`, item.runId);
    } else if (item.type === "subagent" && item.origin === "app_owned" && item.runId !== null) {
      const children = delegatedChildrenByRun.get(item.runId) ?? new Set<string>();
      children.add(item.subagentId);
      delegatedChildrenByRun.set(item.runId, children);
    }
  }

  const cache = options?.cache;
  const previous = cache?.feedBuild ?? null;
  let restartIndex = -1;
  if (
    previous !== null &&
    anchoredMessages.length === 0 &&
    previous.attempts === options?.attempts &&
    previous.nodes === options?.nodes &&
    checkpointSummariesEqual(previous.checkpointSummaries, options?.checkpointSummaries) &&
    mapsEqual(previous.foldedAnswerRunIdByMessageId, foldedAnswerRunIdByMessageId) &&
    setMapsEqual(previous.delegatedChildrenByRun, delegatedChildrenByRun)
  ) {
    const firstChanged = firstChangedIndex(previous.rows, visibleTurnItems);
    restartIndex = previous.restarts.length - 1;
    while (restartIndex >= 0 && previous.restarts[restartIndex]!.row > firstChanged) {
      restartIndex -= 1;
    }
  }
  const restart = restartIndex === -1 ? null : previous!.restarts[restartIndex]!;
  const prefix = restart === null ? [] : previous!.feed.slice(0, restart.feedLength);
  const restarts = restart === null ? [] : previous!.restarts.slice(0, restartIndex + 1);

  const entries: RawThreadFeedEntry[] = [];
  const entryRows: number[] = [];
  // A stopped compaction's own row already says it stopped. A `/compact` run stopped
  // before its provider started has no such row, so it keeps the interrupted one.
  const compactPromptRunIds = new Set<RunId>();
  const compactedRunIds = new Set<RunId>();
  for (const { item } of visibleTurnItems) {
    if (item.runId === null) continue;
    if (item.type === "user_message" && isCompactionCommandMessage({ role: "user", ...item })) {
      compactPromptRunIds.add(item.runId);
    } else if (item.type === "compaction") {
      compactedRunIds.add(item.runId);
    }
  }
  for (let index = restart?.row ?? 0; index < visibleTurnItems.length; index += 1) {
    const row = visibleTurnItems[index]!;
    const item = row.item;
    if (turnItemIsWorkspacePreparation(item) && !item.deferredWork) continue;
    if (
      item.type === "todo_list" ||
      item.type === "checkpoint" ||
      (item.type === "assistant_message" &&
        !item.attachments?.length &&
        turnItemIsReactionOnlyAssistantMessage(item))
    )
      continue;
    if (
      item.type === "user_message" &&
      item.inputIntent === "queued_turn" &&
      item.status === "pending"
    )
      continue;
    if (
      item.type === "user_message" &&
      foldedAnswerRunIdByMessageId.get(item.messageId) === item.runId
    )
      continue;
    if (
      item.type === "run_interrupt_request" ||
      (item.type === "run_interrupt_result" &&
        item.runId !== null &&
        compactPromptRunIds.has(item.runId) &&
        compactedRunIds.has(item.runId))
    ) {
      continue;
    }
    const attemptId = resolveAttemptId(item);
    const cached = projectedEntriesCache.get(row);
    if (cached?.attemptId === attemptId) {
      for (const entry of cached.entries) {
        entries.push(entry);
        entryRows.push(index);
      }
      continue;
    }
    const createdAt = DateTime.formatIso(item.startedAt ?? item.updatedAt);
    const render =
      item.type === "dynamic_tool" && item.status === "completed"
        ? htmlRenderFromToolItem(item)
        : undefined;
    if (render) {
      const entry: RawThreadFeedEntry = {
        type: "html-render",
        id: `html-render:${row.visibility}:${row.sourceThreadId}:${row.sourceItemId}`,
        createdAt,
        runId: item.runId,
        render,
      };
      projectedEntriesCache.set(row, { attemptId, entries: [entry] });
      entries.push(entry);
      entryRows.push(index);
      continue;
    }
    const sentMessage =
      item.type === "dynamic_tool" && item.status === "completed"
        ? sentMessageFromToolItem(item)
        : undefined;
    if (sentMessage !== undefined) {
      const entry: RawThreadFeedEntry = {
        type: "sent-message",
        id: `sent-message:${row.visibility}:${row.sourceThreadId}:${row.sourceItemId}`,
        itemId: row.sourceItemId,
        createdAt,
        runId: item.runId,
        text: sentMessage,
      };
      projectedEntriesCache.set(row, { attemptId, entries: [entry] });
      entries.push(entry);
      entryRows.push(index);
      continue;
    }
    if (item.type === "user_message" || item.type === "assistant_message") {
      const updatedAt = DateTime.formatIso(item.updatedAt);
      const entry: RawThreadFeedEntry = {
        type: "message",
        id: item.messageId,
        createdAt,
        message: {
          id: item.messageId,
          role: item.type === "user_message" ? "user" : "assistant",
          text:
            item.type === "assistant_message" ? parseAssistantReactions(item.text).body : item.text,
          ...(item.type === "user_message" && item.context ? { context: item.context } : {}),
          attachments: item.attachments ?? [],
          runId: item.runId,
          streaming: item.type === "assistant_message" && item.streaming,
          ...(item.type === "user_message"
            ? {
                inputIntent: item.inputIntent,
                createdBy: item.createdBy,
                creationSource: item.creationSource,
                ...(item.scheduledTaskId ? { scheduledTaskId: item.scheduledTaskId } : {}),
                ...(item.senderThreadId ? { senderThreadId: item.senderThreadId } : {}),
                ...(item.linkedSender ? { linkedSender: item.linkedSender } : {}),
                ...(item.idleCompaction ? { idleCompaction: item.idleCompaction } : {}),
              }
            : {}),
          visibility: row.visibility,
          sourceThreadId: row.sourceThreadId,
          createdAt,
          updatedAt,
          projectedItem: row,
        },
      };
      projectedEntriesCache.set(row, { attemptId, entries: [entry] });
      entries.push(entry);
      entryRows.push(index);
      continue;
    }
    const activity = toFeedActivity(row, attemptId);
    const rowEntries: RawThreadFeedEntry[] = [
      { type: "activity", id: activity.id, createdAt, runId: item.runId, activity },
    ];
    // The card follows its tool activity: a feed restart resumes after a row's last entry.
    const app = item.type === "dynamic_tool" ? mcpAppFromToolItem(item) : undefined;
    if (app) {
      rowEntries.push({
        type: "mcp-app",
        id: `mcp-app:${row.visibility}:${row.sourceThreadId}:${row.sourceItemId}`,
        createdAt,
        runId: item.runId,
        sourceThreadId: row.sourceThreadId,
        itemId: row.sourceItemId,
        revision: turnItemDetailRevision(item),
        app,
      });
    }
    projectedEntriesCache.set(row, { attemptId, entries: rowEntries });
    for (const entry of rowEntries) {
      entries.push(entry);
      entryRows.push(index);
    }
  }
  const retainedMessageIds = new Set([
    ...foldedAnswerRunIdByMessageId.keys(),
    ...entries.flatMap((entry) => (entry.type === "message" ? [entry.id] : [])),
  ]);
  const appendLocalMessage = (message: LocalThreadMessage): RawThreadFeedEntry => {
    const cached = localMessageEntriesCache.get(message);
    if (cached) return cached;
    const entry: Extract<RawThreadFeedEntry, { readonly type: "message" }> = {
      type: "message",
      id: message.id,
      createdAt: message.createdAt,
      message: {
        id: message.id,
        role: message.role === "assistant" ? "assistant" : "user",
        text: message.text,
        ...(message.context ? { context: message.context } : {}),
        attachments: message.attachments ?? [],
        runId: null,
        streaming: message.streaming,
        visibility: "local",
        sourceThreadId: ThreadId.make("local-feedback"),
        createdAt: message.createdAt,
        updatedAt: message.updatedAt,
      },
    };
    localMessageEntriesCache.set(message, entry);
    return entry;
  };
  for (const message of anchoredMessages) {
    if (retainedMessageIds.has(message.id)) continue;
    retainedMessageIds.add(message.id);
    const entry = appendLocalMessage(message);
    const insertionIndex = entries.findIndex(
      (candidate) => candidate.createdAt > message.createdAt,
    );
    if (insertionIndex === -1) entries.push(entry);
    else entries.splice(insertionIndex, 0, entry);
  }
  const checkpointByMessageId = new Map(
    (options?.checkpointSummaries ?? [])
      .filter((checkpoint) => checkpoint.status === "ready" && checkpoint.files.length > 0)
      .map((checkpoint) => [checkpoint.assistantMessageId, checkpoint]),
  );
  const grouped = groupAdjacentActivities(
    entries.map((entry) => {
      if (entry.type !== "message" || entry.message.role !== "assistant") return entry;
      const checkpointSummary = checkpointByMessageId.get(entry.message.id);
      if (!checkpointSummary || checkpointSummary.runId !== entry.message.runId) return entry;
      return { ...entry, message: { ...entry.message, checkpointSummary } };
    }),
    delegatedChildrenByRun,
    // Anchored messages shift entries away from their rows; such a build is not reused.
    anchoredMessages.length > 0
      ? undefined
      : (entryIndex, groupedLength) =>
          restarts.push({
            row: entryRows[entryIndex]! + 1,
            feedLength: prefix.length + groupedLength,
          }),
  );
  const feed = prefix.length === 0 ? grouped : prefix.concat(grouped);
  if (cache) {
    cache.feedBuild =
      anchoredMessages.length > 0
        ? null
        : {
            rows: visibleTurnItems,
            attempts: options?.attempts,
            nodes: options?.nodes,
            checkpointSummaries: options?.checkpointSummaries,
            foldedAnswerRunIdByMessageId,
            delegatedChildrenByRun,
            feed,
            restarts,
          };
  }
  return feed;
}
