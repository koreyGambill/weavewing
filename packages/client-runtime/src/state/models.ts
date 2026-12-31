import { threadBackgroundWorkHoldsCompletion } from "@weave/shared/orchestrationV2PendingBackgroundWork";
import { threadPullRequestsOf } from "../threadPullRequests.ts";
import type {
  AgentThreadTag,
  ThreadLinkedPullRequest,
  EnvironmentId,
  MessageId,
  OrchestrationProjectShell,
  OrchestrationV2ProviderGoal,
  OrchestrationV2RunStatus,
  OrchestrationV2ProviderFailureClass,
  OrchestrationV2ClientThreadProjection,
  OrchestrationV2ThreadShell,
  PlanId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@weave/contracts";
import * as DateTime from "effect/DateTime";

import { formatSubagentDisplayTitle } from "./subagentDisplay.ts";

export interface EnvironmentProject extends OrchestrationProjectShell {
  readonly environmentId: EnvironmentId;
  readonly isScratch?: true;
}

/**
 * The projection stays nested so the server projection and all structurally
 * shared collections retain their identities.
 */
export interface EnvironmentThread {
  readonly environmentId: EnvironmentId;
  readonly projection: OrchestrationV2ClientThreadProjection;
}

type ProjectionTurnItem = OrchestrationV2ClientThreadProjection["turnItems"][number];
type StreamedProjectionTurnItem = Extract<
  ProjectionTurnItem,
  { readonly type: "assistant_message" | "reasoning" }
>;

/** A turn item without the fields that move while it streams. */
export type ThreadStructureTurnItem =
  | Exclude<ProjectionTurnItem, StreamedProjectionTurnItem>
  | Omit<Extract<ProjectionTurnItem, { readonly type: "assistant_message" }>, "text" | "updatedAt">
  | Omit<Extract<ProjectionTurnItem, { readonly type: "reasoning" }>, "text" | "updatedAt">;

export type ThreadStructureVisibleTurnItem = Omit<
  OrchestrationV2ClientThreadProjection["visibleTurnItems"][number],
  "item"
> & {
  readonly item: ThreadStructureTurnItem;
};

/**
 * A thread projection without the fields that move while a reply streams, so a
 * reader of the quiet thread cannot depend on them and go stale. A full
 * projection is assignable to it.
 */
export type ThreadStructureThread = Omit<
  OrchestrationV2ClientThreadProjection["thread"],
  "updatedAt" | "lastVisitedAt"
>;

export type ThreadStructure = Omit<
  OrchestrationV2ClientThreadProjection,
  "thread" | "turnItems" | "visibleTurnItems" | "updatedAt"
> & {
  readonly thread: ThreadStructureThread;
  readonly turnItems: ReadonlyArray<ThreadStructureTurnItem>;
  readonly visibleTurnItems: ReadonlyArray<ThreadStructureVisibleTurnItem>;
};

export interface EnvironmentThreadStructure {
  readonly environmentId: EnvironmentId;
  readonly projection: ThreadStructure;
}

/** `other` covers an agent's stop and records that do not say who asked. */
export type RunCutShortBy = "user" | "restart" | "other";

export interface ThreadRunSummary {
  readonly runId: RunId;
  readonly status: OrchestrationV2RunStatus;
  readonly requestedAt: string | null;
  readonly startedAt: string | null;
  /** While the provider has not started the run: when its message left the queue for it. */
  readonly startingAt?: string;
  readonly completedAt: string | null;
  readonly assistantMessageId: MessageId | null;
  /**
   * The run is still open, but its provider turn already ended, so nothing is
   * generating while the server settles it.
   */
  readonly turnEnded?: boolean;
  /**
   * Set while the run is open but its provider has not started a turn, so the
   * provider is still launching and nothing is generating. Clients show it
   * instead of "Thinking".
   */
  readonly providerStartingLabel?: string;
  /** Who or what ended the run before it finished. Set only on a run that was cut short. */
  readonly cutShortBy?: RunCutShortBy;
  readonly sourcePlanRef?: {
    readonly threadId: ThreadId;
    readonly planId: PlanId;
  };
}

export interface ThreadRuntimeSummary {
  readonly status: OrchestrationV2RunStatus | "idle";
  readonly activeRunId: RunId | null;
  readonly activityStartedAt?: string | null | undefined;
  readonly providerInstanceId: ProviderInstanceId;
  readonly providerName: string | null;
  readonly lastError: string | null;
  readonly lastErrorClass?: OrchestrationV2ProviderFailureClass | null;
  readonly lastErrorCode?: string | null;
  readonly usageLimitResetAt?: string | null;
  readonly updatedAt: string;
}

/** The runtime summary a thread's structure determines; see ThreadStructure. */
export type ThreadStructureRuntime = Omit<ThreadRuntimeSummary, "updatedAt">;

export function threadRuntimeIsActive(runtime: ThreadStructureRuntime | null | undefined): boolean {
  return runtime !== null && runtime !== undefined && threadRunStatusIsActive(runtime.status);
}

export function threadRuntimeCanArchive(runtime: ThreadRuntimeSummary | null | undefined): boolean {
  if (runtime?.status === "queued") return runtime.activeRunId === null;
  return (
    runtime?.status !== "preparing" &&
    runtime?.status !== "starting" &&
    runtime?.status !== "running"
  );
}

function threadRunStatusIsActive(status: ThreadRuntimeSummary["status"]): boolean {
  return (
    status === "preparing" ||
    status === "queued" ||
    status === "starting" ||
    status === "running" ||
    status === "waiting"
  );
}

export interface ThreadDevelopmentEnvironment {
  readonly xwingEnvironmentId: string;
  readonly number: number | null;
  readonly name: string;
  readonly checkoutPath: string;
  readonly selectedAt: string;
}

export interface EnvironmentThreadShell {
  readonly environmentId: EnvironmentId;
  readonly id: ThreadId;
  readonly projectId: ProjectId;
  readonly title: string;
  readonly glyphSeed?: number;
  readonly providerInstanceId: ProviderInstanceId;
  readonly modelSelection: OrchestrationV2ThreadShell["modelSelection"];
  readonly runtimeMode: OrchestrationV2ThreadShell["runtimeMode"];
  readonly interactionMode: OrchestrationV2ThreadShell["interactionMode"];
  readonly branch: string | null;
  readonly worktreePath: string | null;
  readonly lineage: OrchestrationV2ThreadShell["lineage"];
  readonly forkedFrom: OrchestrationV2ThreadShell["forkedFrom"];
  readonly contextRewind?: OrchestrationV2ThreadShell["contextRewind"];
  readonly linkOrigin: OrchestrationV2ThreadShell["linkOrigin"] | null;
  /** The thread in a linked environment that delegated this one, if one did. */
  readonly delegatedFrom: OrchestrationV2ThreadShell["delegatedFrom"] | null;
  /** What the parent asked this delegated child to act as. */
  readonly delegateRole?: OrchestrationV2ThreadShell["delegateRole"];
  /** The automation whose run started this thread. */
  readonly automationTaskId?: OrchestrationV2ThreadShell["automationTaskId"];
  readonly activeProviderThreadId: OrchestrationV2ThreadShell["activeProviderThreadId"];
  readonly latestRun: ThreadRunSummary | null;
  readonly latestRunReactionOnly?: boolean;
  readonly unreadReplyLine?: string;
  readonly unreadEarlierReply?: string;
  readonly latestRunStoppedByUserAt?: string;
  readonly latestRunHelpersStoppedByUserAt?: string;
  readonly runtime: ThreadRuntimeSummary | null;
  readonly blockedOnThreadWait?: boolean;
  /** Threads the blocked run waits on, when it names them. */
  readonly awaitedThreads?: OrchestrationV2ThreadShell["awaitedThreads"];
  /** The server's handoff guard sees work it would stop first; absent from older servers. */
  readonly workInFlight?: boolean;
  /** A queued follow-up Stop would hold, which a handoff refuses; absent from older servers. */
  readonly hasQueuedRun?: boolean;
  /** Why a restart holds a message of the user; absent when none is held so. */
  readonly heldByRestart?: OrchestrationV2ThreadShell["heldByRestart"];
  readonly latestRunCutOffByRestart?: OrchestrationV2ThreadShell["latestRunCutOffByRestart"];
  readonly latestUserMessageAt: string | null;
  readonly latestUserAuthoredMessageAt?: string | null;
  readonly hasPendingApprovals: boolean;
  /** A run the user started by discussing an approval is still queued or open. */
  readonly discussingApproval?: boolean;
  readonly hasPendingUserInput: boolean;
  readonly pendingUserInputAt?: string | null;
  readonly pendingSubagentRequest?: PendingSubagentRequest | null;
  /** Questions and user tasks still waiting, capped; absent before the first. */
  readonly waiting?: OrchestrationV2ThreadShell["waiting"];
  /** Items waiting on the user per kind; absent before the first. */
  readonly waitingCounts?: OrchestrationV2ThreadShell["waitingCounts"];
  readonly waitingAnswers?: OrchestrationV2ThreadShell["waitingAnswers"];
  /** Flagged passages, open ones first, capped; absent before the first. */
  readonly waitingFlags?: OrchestrationV2ThreadShell["waitingFlags"];
  /** Agent proposals in the thread record waiting for the user; absent when none. */
  readonly recordDraftCount?: number;
  /** Decisions this thread proposed that await the user; absent when none. */
  readonly pendingDecisionCount?: number;
  readonly hasActionableProposedPlan: boolean;
  readonly pendingBackgroundTasks: ReadonlyArray<
    NonNullable<OrchestrationV2ThreadShell["pendingBackgroundTasks"]>[number]
  >;
  readonly providerInstanceHistory: ReadonlyArray<ProviderInstanceId>;
  readonly goal: OrchestrationV2ProviderGoal | null;
  readonly itemCount: number;
  readonly visibleItemCount: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly archivedAt: string | null;
  readonly continuedFrom?: NonNullable<OrchestrationV2ThreadShell["continuedFrom"]>;
  readonly continuedOn?: NonNullable<OrchestrationV2ThreadShell["continuedOn"]>;
  readonly settledOverride: "settled" | "active" | null;
  readonly settledAt: string | null;
  readonly unsettledAt: string | null;
  readonly snoozedUntil: string | null;
  readonly snoozedAt: string | null;
  readonly limitRecovery?: import("@weave/contracts").OrchestrationV2LimitRecovery | null;
  readonly pinnedAt: string | null;
  readonly autoSettleDisabledAt?: string | null;
  readonly pinOrderKey: string | null;
  readonly activeOrderKey: string | null;
  /** Absent when the server never recorded one, so the client's local grouping still applies. */
  readonly tags?: readonly string[];
  /** Which of the tags agents applied, and who. */
  readonly agentTags?: readonly AgentThreadTag[];
  readonly sidebarGroup?: string | null;
  readonly homeProfileId?: NonNullable<OrchestrationV2ThreadShell["homeProfileId"]>;
  readonly shownInProfileIds?: NonNullable<OrchestrationV2ThreadShell["shownInProfileIds"]>;
  /** Claude only: tools switched on, and MCP servers left out, for this thread. */
  readonly toolOverrides?: import("@weave/contracts").ThreadToolOverrides;
  readonly compactionOverrides?: import("@weave/contracts").OrchestrationV2AppThread["compactionOverrides"];
  readonly pullRequests: ReadonlyArray<import("@weave/contracts").ThreadPullRequestLink>;
  readonly linkedPullRequest?: ThreadLinkedPullRequest | null;
  readonly branchPullRequest?: ThreadLinkedPullRequest | null;
  /** The Xwing checkout the thread works in; null outside Xwing or from older servers. */
  readonly developmentEnvironment?: ThreadDevelopmentEnvironment | null;
  /**
   * Server-tracked visited watermark. `undefined` means the environment's
   * server predates visited tracking and clients should fall back to any
   * local visited state they keep.
   */
  readonly lastVisitedAt?: string | null;
  /** Server-tracked open history for search ranking. */
  readonly opens?: import("@weave/contracts").OrchestrationV2ThreadOpens | null;
  readonly titleRegeneration?: { readonly requestId: string; readonly startedAt: string } | null;
  readonly deletedAt: string | null;
  readonly source: OrchestrationV2ThreadShell;
}

function iso(value: DateTime.Utc): string {
  return DateTime.formatIso(value);
}

function nullableIso(value: DateTime.Utc | null): string | null {
  return value === null ? null : iso(value);
}

function terminalRunStatus(status: OrchestrationV2RunStatus): boolean {
  return (
    status === "completed" ||
    status === "interrupted" ||
    status === "failed" ||
    status === "cancelled" ||
    status === "rolled_back"
  );
}

// The server hides the roster while an interruptible run exists; remaining work outranks checkpoint waiting.
function shellRuntime(thread: OrchestrationV2ThreadShell): ThreadRuntimeSummary | null {
  const parkAtIdle = threadBackgroundWorkHoldsCompletion(thread) && thread.status !== "failed";
  if (thread.latestRunId === null && !parkAtIdle) {
    return null;
  }
  const status = parkAtIdle ? "idle" : (thread.activityRunStatus ?? thread.status);
  return {
    status,
    activeRunId: thread.activeRunId,
    activityStartedAt:
      thread.activityRunStartedAt === undefined
        ? undefined
        : nullableIso(thread.activityRunStartedAt),
    providerInstanceId: thread.providerInstanceId,
    providerName: null,
    lastError: thread.lastError ?? null,
    lastErrorClass: thread.lastErrorClass ?? null,
    lastErrorCode: thread.lastErrorCode ?? null,
    usageLimitResetAt: thread.usageLimitResetAt ?? null,
    updatedAt: iso(thread.updatedAt),
  };
}

export function scopeProject(
  environmentId: EnvironmentId,
  project: OrchestrationProjectShell,
): EnvironmentProject {
  return { ...project, environmentId };
}

export type PendingSubagentRequest = "approval" | "user_input";

/**
 * When the thread's latest run finished, or null while it runs. Servers that predate
 * `latestRunCompletedAt` report a finished run by its status, so its shell's update time stands in.
 */
export function latestRunCompletedAt(
  thread: Pick<
    OrchestrationV2ThreadShell,
    "latestRunId" | "latestRunCompletedAt" | "status" | "updatedAt"
  >,
): string | null {
  if (thread.latestRunId === null) return null;
  if (thread.latestRunCompletedAt !== undefined) return nullableIso(thread.latestRunCompletedAt);
  return thread.status === "idle" || terminalRunStatus(thread.status)
    ? iso(thread.updatedAt)
    : null;
}

export function presentThreadShell(
  environmentId: EnvironmentId,
  thread: OrchestrationV2ThreadShell,
  pendingSubagentRequest: PendingSubagentRequest | null = null,
): EnvironmentThreadShell {
  const updatedAt = iso(thread.updatedAt);
  const latestRun =
    thread.latestRunId === null
      ? null
      : ({
          runId: thread.latestRunId,
          status: thread.status === "idle" ? "completed" : thread.status,
          requestedAt: nullableIso(thread.latestRunRequestedAt ?? null),
          startedAt: nullableIso(thread.latestRunStartedAt ?? null),
          completedAt: latestRunCompletedAt(thread),
          assistantMessageId: null,
        } satisfies ThreadRunSummary);
  const runtime = shellRuntime(thread);
  return {
    environmentId,
    id: thread.id,
    projectId: thread.projectId,
    title:
      thread.lineage.relationshipToParent === "subagent"
        ? formatSubagentDisplayTitle(thread.title)
        : thread.title,
    ...(thread.glyphSeed === undefined ? {} : { glyphSeed: thread.glyphSeed }),
    providerInstanceId: thread.providerInstanceId,
    modelSelection: thread.modelSelection,
    runtimeMode: thread.runtimeMode,
    interactionMode: thread.interactionMode,
    branch: thread.branch,
    worktreePath: thread.worktreePath,
    pullRequests: threadPullRequestsOf(thread),
    linkedPullRequest: thread.linkedPullRequest ?? null,
    branchPullRequest: thread.branchPullRequest ?? null,
    developmentEnvironment:
      thread.developmentEnvironment == null
        ? null
        : {
            xwingEnvironmentId: thread.developmentEnvironment.xwingEnvironmentId,
            number: thread.developmentEnvironment.number,
            name: thread.developmentEnvironment.name,
            checkoutPath: thread.developmentEnvironment.checkoutPath,
            selectedAt: iso(thread.developmentEnvironment.selectedAt),
          },
    lineage: thread.lineage,
    forkedFrom: thread.forkedFrom,
    ...(thread.contextRewind === undefined ? {} : { contextRewind: thread.contextRewind }),
    linkOrigin: thread.linkOrigin ?? null,
    delegatedFrom: thread.delegatedFrom ?? null,
    ...(thread.delegateRole === undefined ? {} : { delegateRole: thread.delegateRole }),
    ...(thread.automationTaskId === undefined ? {} : { automationTaskId: thread.automationTaskId }),
    activeProviderThreadId: thread.activeProviderThreadId,
    latestRun,
    ...(thread.latestRunReactionOnly === undefined
      ? {}
      : { latestRunReactionOnly: thread.latestRunReactionOnly }),
    ...(thread.unreadReplyLine === undefined ? {} : { unreadReplyLine: thread.unreadReplyLine }),
    ...(thread.unreadEarlierReply === undefined
      ? {}
      : { unreadEarlierReply: thread.unreadEarlierReply }),
    ...(thread.latestRunCutOffByRestart === undefined
      ? {}
      : { latestRunCutOffByRestart: thread.latestRunCutOffByRestart }),
    ...(thread.latestRunStoppedByUserAt === undefined
      ? {}
      : { latestRunStoppedByUserAt: iso(thread.latestRunStoppedByUserAt) }),
    ...(thread.latestRunHelpersStoppedByUserAt === undefined
      ? {}
      : { latestRunHelpersStoppedByUserAt: iso(thread.latestRunHelpersStoppedByUserAt) }),
    runtime,
    blockedOnThreadWait: thread.blockedOnThreadWait ?? false,
    ...(thread.awaitedThreads === undefined ? {} : { awaitedThreads: thread.awaitedThreads }),
    ...(thread.workInFlight === undefined ? {} : { workInFlight: thread.workInFlight }),
    ...(thread.hasQueuedRun === undefined ? {} : { hasQueuedRun: thread.hasQueuedRun }),
    ...(thread.heldByRestart === undefined ? {} : { heldByRestart: thread.heldByRestart }),
    latestUserMessageAt: nullableIso(thread.latestUserMessageAt),
    ...(thread.latestUserAuthoredMessageAt === undefined
      ? {}
      : { latestUserAuthoredMessageAt: nullableIso(thread.latestUserAuthoredMessageAt) }),
    hasPendingApprovals:
      thread.pendingRuntimeRequest !== null &&
      thread.pendingRuntimeRequest.kind !== "user_input" &&
      thread.pendingRuntimeRequest.kind !== "auth_refresh",
    ...(thread.discussingApproval === true ? { discussingApproval: true } : {}),
    // Async questions count too, so a thread with any open question leaves Working.
    hasPendingUserInput: thread.pendingRuntimeRequest?.kind === "user_input",
    pendingUserInputAt:
      thread.pendingRuntimeRequest?.kind === "user_input"
        ? iso(thread.pendingRuntimeRequest.createdAt)
        : null,
    pendingSubagentRequest,
    ...(thread.waiting === undefined || thread.waitingCounts === undefined
      ? {}
      : { waiting: thread.waiting, waitingCounts: thread.waitingCounts }),
    ...(thread.waitingAnswers === undefined ? {} : { waitingAnswers: thread.waitingAnswers }),
    ...(thread.waitingFlags === undefined ? {} : { waitingFlags: thread.waitingFlags }),
    ...(thread.recordDraftCount ? { recordDraftCount: thread.recordDraftCount } : {}),
    ...(thread.pendingDecisionCount ? { pendingDecisionCount: thread.pendingDecisionCount } : {}),
    hasActionableProposedPlan: thread.hasActionableProposedPlan,
    pendingBackgroundTasks: thread.pendingBackgroundTasks ?? [],
    providerInstanceHistory: thread.providerInstanceHistory ?? [],
    goal: thread.goal ?? null,
    itemCount: thread.itemCount,
    visibleItemCount: thread.visibleItemCount,
    createdAt: iso(thread.createdAt),
    updatedAt,
    archivedAt: nullableIso(thread.archivedAt),
    ...(thread.continuedFrom && { continuedFrom: thread.continuedFrom }),
    ...(thread.continuedOn && { continuedOn: thread.continuedOn }),
    settledOverride: thread.settledOverride,
    settledAt: nullableIso(thread.settledAt),
    unsettledAt: nullableIso(thread.unsettledAt ?? null),
    snoozedUntil: nullableIso(thread.snoozedUntil ?? null),
    snoozedAt: nullableIso(thread.snoozedAt ?? null),
    limitRecovery: thread.limitRecovery ?? null,
    pinnedAt: nullableIso(thread.pinnedAt ?? null),
    autoSettleDisabledAt: nullableIso(thread.autoSettleDisabledAt ?? null),
    pinOrderKey: thread.pinOrderKey ?? null,
    activeOrderKey: thread.activeOrderKey ?? null,
    ...(thread.tags === undefined ? {} : { tags: thread.tags }),
    ...(thread.agentTags === undefined ? {} : { agentTags: thread.agentTags }),
    ...(thread.sidebarGroup === undefined ? {} : { sidebarGroup: thread.sidebarGroup }),
    ...(thread.homeProfileId === undefined ? {} : { homeProfileId: thread.homeProfileId }),
    ...(thread.shownInProfileIds === undefined
      ? {}
      : { shownInProfileIds: thread.shownInProfileIds }),
    ...(thread.toolOverrides === undefined ? {} : { toolOverrides: thread.toolOverrides }),
    ...(thread.compactionOverrides === undefined
      ? {}
      : { compactionOverrides: thread.compactionOverrides }),
    ...(thread.lastVisitedAt === undefined
      ? {}
      : { lastVisitedAt: nullableIso(thread.lastVisitedAt) }),
    opens: thread.opens ?? null,
    titleRegeneration:
      thread.titleRegeneration == null
        ? null
        : {
            requestId: thread.titleRegeneration.requestId,
            startedAt: iso(thread.titleRegeneration.startedAt),
          },
    deletedAt: nullableIso(thread.deletedAt),
    source: thread,
  };
}

export function scopeThreadShell(
  environmentId: EnvironmentId,
  thread: OrchestrationV2ThreadShell,
): EnvironmentThreadShell {
  return presentThreadShell(environmentId, thread);
}

const THREAD_PROVIDER_STACK_LIMIT = 3;

export function resolveThreadProviderStack(
  thread: Pick<EnvironmentThreadShell, "providerInstanceHistory" | "modelSelection" | "runtime">,
): ReadonlyArray<ProviderInstanceId> {
  const current = thread.runtime?.providerInstanceId ?? thread.modelSelection.instanceId;
  const previous = thread.providerInstanceHistory.filter((instanceId) => instanceId !== current);
  return [...previous.slice(-(THREAD_PROVIDER_STACK_LIMIT - 1)), current];
}

const validTime = (value: string | null | undefined) =>
  value != null && Number.isFinite(Date.parse(value)) ? value : null;

/**
 * How long a thread has been at work, for lists. Both shell and detail count from the
 * activity-owning run's work start, never last activity. A wake keeps the start of the work it
 * continues; under a turn in the chat, use `resolveTurnWorkingStartedAt`.
 */
export function resolveThreadWorkingStartedAt(input: {
  readonly latestRun: Pick<
    ThreadRunSummary,
    "runId" | "startedAt" | "requestedAt" | "completedAt"
  > | null;
  readonly runtime: Pick<ThreadRuntimeSummary, "activeRunId" | "activityStartedAt"> | null;
}): string | null {
  if (input.runtime?.activityStartedAt !== undefined)
    return validTime(input.runtime.activityStartedAt);
  const run = input.latestRun;
  if (run?.completedAt === null && run.runId === input.runtime?.activeRunId) {
    return validTime(run.startedAt) ?? validTime(run.requestedAt);
  }
  return null;
}

/**
 * How long the turn at work has run by itself, so the time under it is the one it ends with. Until
 * the provider starts it, it counts from when its message was sent off, not from when it was written.
 */
export function resolveTurnWorkingStartedAt(input: {
  readonly latestRun: Pick<
    ThreadRunSummary,
    "runId" | "status" | "startedAt" | "startingAt" | "requestedAt" | "completedAt"
  > | null;
  readonly runtime: Pick<ThreadRuntimeSummary, "activeRunId" | "activityStartedAt"> | null;
}): string | null {
  const run = input.latestRun;
  const atWork =
    run !== null &&
    run.completedAt === null &&
    (run.status === "preparing" ||
      run.status === "starting" ||
      run.status === "running" ||
      run.status === "waiting");
  return (
    (atWork ? (validTime(run.startedAt) ?? validTime(run.startingAt)) : null) ??
    resolveThreadWorkingStartedAt(input)
  );
}

export function formatWorkingDurationLabel(elapsedMs: number): string {
  const seconds = Number.isFinite(elapsedMs) ? Math.max(0, Math.floor(elapsedMs / 1000)) : 0;
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}
