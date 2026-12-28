import {
  latestExecutedRun,
  latestRootProviderFailure,
  latestUnheldRun,
  threadErrorSummary,
  usageLimitRunPresentedAsLatest,
} from "@weave/shared/orchestrationV2ThreadError";
import {
  isOrchestrationV2WorkActive,
  isProviderNativeSubagentThread,
  latestProviderTurnForAttempt,
  PROVIDER_DISPLAY_NAMES,
  type ModelSelection,
  type OrchestrationV2NotificationSource,
  type OrchestrationV2PendingBackgroundTask,
  type OrchestrationV2ProviderGoal,
  type OrchestrationV2ProviderSession,
  type ServerProvider,
  type ServerProviderModel,
  type OrchestrationV2ExecutionNode,
  type OrchestrationV2LimitRecovery,
  type OrchestrationV2ClientThreadProjection,
  orchestrationV2RunWorkStartedAt,
  type RunId,
  type ThreadId,
  type EnvironmentId,
  type OrchestrationV2Subagent,
  type OrchestrationV2Run,
} from "@weave/contracts";
import {
  threadBackgroundWorkHoldsCompletion,
  threadBackgroundTasksHoldingCompletion,
  derivePendingBackgroundWork,
  isPullRequestWatchTask,
} from "@weave/shared/orchestrationV2PendingBackgroundWork";
import {
  getModelSelectionStringOptionValue,
  getProviderOptionCurrentLabel,
  getProviderOptionStatedValue,
  resolveSelectableModel,
  withLegacyUltracodeEffort,
} from "@weave/shared/model";
import { formatDuration } from "@weave/shared/orchestrationTiming";
import * as DateTime from "effect/DateTime";

import {
  threadRuntimeIsActive,
  type RunCutShortBy,
  type ThreadRunSummary,
  type ThreadRuntimeSummary,
  type ThreadStructure,
  type ThreadStructureRuntime,
  type ThreadStructureTurnItem,
  type EnvironmentThreadShell,
} from "./models.ts";
import { commandDisplayText } from "../work-log/commandLabel.ts";
import { formatSubagentDisplayTitle } from "./subagentDisplay.ts";
import { isTerminalSubagentStatus } from "./subagentRuntime.ts";

const ACTIVITY_RUN_STATUSES = new Set(["preparing", "starting", "running", "waiting"]);
const INTERRUPTIBLE_RUN_STATUSES = new Set(["preparing", "starting", "running"]);
// Preparing runs show their workspace setup instead.
const PROVIDER_STARTING_RUN_STATUSES = new Set(["starting", "running"]);

const EMPTY_EXTENSION_STATUSES: NonNullable<OrchestrationV2ProviderSession["extensionStatuses"]> =
  [];

/** Only the selected provider's current session can supply transient extension status. */
export function deriveProviderExtensionStatuses(
  projection:
    | (Pick<ThreadStructure, "thread"> & {
        readonly providerThreads: ReadonlyArray<
          Pick<
            ThreadStructure["providerThreads"][number],
            "id" | "providerSessionId" | "providerInstanceId"
          >
        >;
        readonly providerSessions: ReadonlyArray<
          Pick<
            OrchestrationV2ProviderSession,
            "id" | "providerInstanceId" | "status" | "extensionStatuses"
          >
        >;
      })
    | null,
) {
  if (projection === null) return EMPTY_EXTENSION_STATUSES;
  const instanceId = projection.thread.modelSelection.instanceId;
  const activeThread = projection.providerThreads.find(
    (thread) => thread.id === projection.thread.activeProviderThreadId,
  );
  if (activeThread !== undefined && activeThread.providerInstanceId !== instanceId)
    return EMPTY_EXTENSION_STATUSES;
  const session = projection.providerSessions.findLast(
    (session) =>
      session.providerInstanceId === instanceId &&
      (activeThread === undefined || session.id === activeThread.providerSessionId),
  );
  return session === undefined || session.status === "stopped"
    ? EMPTY_EXTENSION_STATUSES
    : (session.extensionStatuses ?? EMPTY_EXTENSION_STATUSES);
}

function latestMatchingRun(
  projection: ThreadStructure,
  predicate: (run: OrchestrationV2ClientThreadProjection["runs"][number]) => boolean,
): OrchestrationV2ClientThreadProjection["runs"][number] | null {
  return projection.runs.reduce<OrchestrationV2ClientThreadProjection["runs"][number] | null>(
    (latest, candidate) =>
      predicate(candidate) && (latest === null || candidate.ordinal > latest.ordinal)
        ? candidate
        : latest,
    null,
  );
}

function providerStartingLabel(
  projection: ThreadStructure,
  run: OrchestrationV2ClientThreadProjection["runs"][number],
): string {
  const driver = projection.providerSessions.findLast(
    (session) => session.providerInstanceId === run.providerInstanceId,
  )?.driver;
  const name = driver === undefined ? undefined : PROVIDER_DISPLAY_NAMES[driver];
  return name === undefined ? "Starting" : `Starting ${name}`;
}

// The server derives this notice's id from the run it ended.
const RESTART_NOTICE_ID_SUFFIX = ":signal:server-recovery";

function runCutShortBy(
  projection: Pick<ThreadStructure, "turnItems">,
  run: Pick<OrchestrationV2Run, "id" | "status">,
): RunCutShortBy | undefined {
  if (run.status !== "interrupted" && run.status !== "cancelled") return undefined;
  let restarted = false;
  for (const item of projection.turnItems) {
    if (item.runId !== run.id) continue;
    if (item.type === "run_interrupt_request" && item.byUserAt !== undefined) return "user";
    restarted ||= item.type === "system_notice" && item.id.endsWith(RESTART_NOTICE_ID_SUFFIX);
  }
  return restarted ? "restart" : "other";
}

/** How a turn that was cut short reads in the chat; null for one that was not. */
export function cutShortRunLabel(
  run: Pick<ThreadRunSummary, "status" | "cutShortBy"> | null,
  durationMs: number | null,
): string | null {
  if (run?.status !== "interrupted" && run?.status !== "cancelled") return null;
  const after = durationMs === null ? "" : ` after ${formatDuration(durationMs)}`;
  if (run.cutShortBy === "user") return after ? `You stopped${after}` : "You stopped this response";
  return run.cutShortBy === "restart" ? `Cut off by a restart${after}` : `Stopped${after}`;
}

function summarizeThreadRun(
  projection: ThreadStructure,
  run: OrchestrationV2ClientThreadProjection["runs"][number],
): ThreadRunSummary {
  const turnStatus = ACTIVITY_RUN_STATUSES.has(run.status)
    ? latestProviderTurnForAttempt(projection.providerTurns, run.activeAttemptId)?.status
    : undefined;
  const cutShortBy = runCutShortBy(projection, run);
  // The server writes a run's message to the chat as it sends the run off.
  const startingAt =
    run.startedAt === null && ACTIVITY_RUN_STATUSES.has(run.status)
      ? projection.turnItems.find((item) => item.runId === run.id && item.startedAt !== null)
          ?.startedAt
      : undefined;
  return {
    runId: run.id,
    status: run.status,
    requestedAt: DateTime.formatIso(run.requestedAt),
    startedAt: run.startedAt === null ? null : DateTime.formatIso(run.startedAt),
    ...(startingAt == null ? {} : { startingAt: DateTime.formatIso(startingAt) }),
    completedAt: run.completedAt === null ? null : DateTime.formatIso(run.completedAt),
    assistantMessageId:
      projection.messages.findLast(
        (message) => message.runId === run.id && message.role === "assistant",
      )?.id ?? null,
    // A run counts as running before its provider opens; until a turn appears,
    // the provider can still be launching for minutes.
    ...(turnStatus === undefined
      ? PROVIDER_STARTING_RUN_STATUSES.has(run.status)
        ? { providerStartingLabel: providerStartingLabel(projection, run) }
        : {}
      : turnStatus === "pending" || turnStatus === "running"
        ? {}
        : { turnEnded: true }),
    ...(cutShortBy === undefined ? {} : { cutShortBy }),
    ...(run.sourcePlanRef === undefined ? {} : { sourcePlanRef: run.sourcePlanRef }),
  };
}

type TimedRun = Pick<OrchestrationV2Run, "id" | "startedAt" | "completedAt">;

export type FinishedRunTimes = ReadonlyMap<
  RunId,
  { readonly startedAt: string; readonly completedAt: string }
>;

const finishedRunTimesByRuns = new WeakMap<ReadonlyArray<TimedRun>, FinishedRunTimes>();

/**
 * When each finished run started and ended, so a turn keeps its time once it is no longer the
 * latest. The same runs return the same map, which lets a streaming update reuse built rows.
 */
export function finishedRunTimes(runs: ReadonlyArray<TimedRun>): FinishedRunTimes {
  const known = finishedRunTimesByRuns.get(runs);
  if (known !== undefined) return known;
  const times: FinishedRunTimes = new Map(
    runs.flatMap(({ id, startedAt, completedAt }) =>
      startedAt === null || completedAt === null
        ? []
        : [
            [
              id,
              {
                startedAt: DateTime.formatIso(startedAt),
                completedAt: DateTime.formatIso(completedAt),
              },
            ] as const,
          ],
    ),
  );
  finishedRunTimesByRuns.set(runs, times);
  return times;
}

/** Whether two maps say the same, as after a run update that finishes no run. */
export function sameFinishedRunTimes(
  left: FinishedRunTimes | undefined,
  right: FinishedRunTimes | undefined,
): boolean {
  if (left === right) return true;
  if (left === undefined || right === undefined || left.size !== right.size) return false;
  for (const [runId, times] of left) {
    const other = right.get(runId);
    if (times.startedAt !== other?.startedAt || times.completedAt !== other.completedAt)
      return false;
  }
  return true;
}

function presentedUsageLimitRun(
  projection: ThreadStructure,
): OrchestrationV2ClientThreadProjection["runs"][number] | null {
  const providerSession = projection.providerSessions.findLast(
    (session) => session.providerInstanceId === projection.thread.providerInstanceId,
  );
  return usageLimitRunPresentedAsLatest(
    projection.runs,
    projection.turnItems,
    providerSession?.lastError ?? null,
  );
}

function presentedLatestRun(
  projection: ThreadStructure,
): OrchestrationV2ClientThreadProjection["runs"][number] | null {
  return presentedUsageLimitRun(projection) ?? latestUnheldRun(projection.runs);
}

export function deriveLatestThreadRun(projection: ThreadStructure): ThreadRunSummary | null {
  const run = presentedLatestRun(projection);
  return run === null ? null : summarizeThreadRun(projection, run);
}

export function deriveThreadActivityRun(projection: ThreadStructure): ThreadRunSummary | null {
  const run =
    latestMatchingRun(projection, (candidate) => ACTIVITY_RUN_STATUSES.has(candidate.status)) ??
    presentedLatestRun(projection);
  return run === null ? null : summarizeThreadRun(projection, run);
}

/**
 * Provider-native subagent threads never get app runs: their work is a runless
 * root turn whose status follows the subagent.
 */
export function deriveRunlessWorkStartedAt(projection: ThreadStructure): string | null {
  const status = deriveProviderSubagentStatus(projection);
  return status !== null && isOrchestrationV2WorkActive(status.status) ? status.startedAt : null;
}

export interface ProviderSubagentStatus {
  readonly status: OrchestrationV2ExecutionNode["status"];
  readonly startedAt: string | null;
  readonly completedAt: string | null;
}

export function deriveProviderSubagentStatus(
  projection: ThreadStructure,
): ProviderSubagentStatus | null {
  if (!isProviderNativeSubagentThread(projection.thread)) return null;
  const node = projection.nodes.findLast(
    (candidate) => candidate.kind === "root_turn" && candidate.runId === null,
  );
  if (node === undefined) return null;
  return {
    status: node.status,
    startedAt: node.startedAt ? DateTime.formatIso(node.startedAt) : null,
    completedAt: node.completedAt ? DateTime.formatIso(node.completedAt) : null,
  };
}

export function deriveReportedModelSelection(projection: ThreadStructure): ModelSelection | null {
  const providerThread = projection.providerThreads.find(
    (candidate) =>
      candidate.id === projection.thread.activeProviderThreadId &&
      candidate.providerInstanceId === projection.thread.modelSelection.instanceId,
  );
  return providerThread?.nativeMetadata?.modelSelection ?? null;
}

export const REASONING_EFFORT_OPTION_IDS: ReadonlyArray<string> = [
  "reasoningEffort",
  "effort",
  "reasoning",
  "variant",
  "reasoning_effort",
  "thinking_level",
];

export function formatModelSelectionEffort(
  selection: ModelSelection,
  models: ReadonlyArray<ServerProviderModel> = [],
  reportedSelection?: ModelSelection | null,
): string | null {
  const caps = models.find((model) => model.slug === selection.model)?.capabilities;
  if (!caps) return null;
  const options = withLegacyUltracodeEffort(caps.optionDescriptors, selection.options);
  const current = options ? { ...selection, options } : selection;
  for (const id of REASONING_EFFORT_OPTION_IDS) {
    const descriptor = caps.optionDescriptors?.find((candidate) => candidate.id === id);
    if (descriptor?.type !== "select") continue;
    const value = getProviderOptionStatedValue(id, current, reportedSelection);
    if (value === undefined && id !== "variant") continue;
    if (typeof value === "boolean") continue;
    // Bypass picker normalization so an obsolete choice cannot become a catalog default.
    const label = getProviderOptionCurrentLabel(
      { ...descriptor, currentValue: value },
      current,
      reportedSelection,
    );
    if (label) return label;
  }
  return null;
}

/** A reported model the picker catalog does not know, such as `claude-opus-5[1m]`, keeps its raw effort. */
export function formatSubagentEffort(input: {
  readonly modelSlug: string | null;
  readonly modelSelection: ModelSelection | undefined;
  readonly provider: Pick<ServerProvider, "driver" | "models"> | undefined;
}): string | null {
  const { modelSlug, modelSelection: selection, provider } = input;
  if (!provider || !selection || !modelSlug) return null;
  const selectionSlug =
    resolveSelectableModel(provider.driver, selection.model, provider.models) ??
    selection.model.trim();
  if (selectionSlug !== modelSlug) return null;
  if (provider.models.some((model) => model.slug === modelSlug)) {
    return formatModelSelectionEffort({ ...selection, model: modelSlug }, provider.models);
  }
  return (
    REASONING_EFFORT_OPTION_IDS.map((id) => getModelSelectionStringOptionValue(selection, id)).find(
      Boolean,
    ) ?? null
  );
}

const SUBAGENT_STATUS_LABELS: Record<OrchestrationV2ExecutionNode["status"], string> = {
  idle: "Idle",
  pending: "Working",
  running: "Working",
  waiting: "Waiting",
  completed: "Completed",
  interrupted: "Interrupted",
  failed: "Failed",
  cancelled: "Cancelled",
  rolled_back: "Cancelled",
};

export function formatProviderSubagentStatus(
  status: ProviderSubagentStatus | null,
  nowMs: number,
): string {
  if (status === null) return "Starting";
  const label = SUBAGENT_STATUS_LABELS[status.status];
  const live = isOrchestrationV2WorkActive(status.status);
  if (!live && status.status !== "completed") return label;
  const start = status.startedAt === null ? Number.NaN : Date.parse(status.startedAt);
  const end = live
    ? nowMs
    : status.completedAt === null
      ? Number.NaN
      : Date.parse(status.completedAt);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return label;
  const elapsed = formatDuration(Math.max(1_000, Math.floor((end - start) / 1_000) * 1_000));
  return live ? `${label} ${elapsed}` : `${label} in ${elapsed}`;
}

/** The run a manual continuation resumes; the server holds the queue until it does. */
export function deriveResumableRunId(
  projection: Pick<ThreadStructure, "runs" | "turnItems">,
  runtime: Pick<ThreadStructureRuntime, "lastErrorClass"> | null,
): RunId | null {
  const run = latestExecutedRun(projection.runs);
  if (run?.status === "interrupted") return run.id;
  return run?.status === "failed" &&
    runtime?.lastErrorClass === "usage_limit" &&
    latestRootProviderFailure(run, projection.turnItems)?.class === "usage_limit"
    ? run.id
    : null;
}

/**
 * Whether Resume can start: the run's continuation, else the held queue. The server refuses that
 * continuation while any request is pending, so the queue must not be released in its place.
 */
export function canResumeThread(
  projection: Pick<ThreadStructure, "runtimeRequests">,
  resumableRunId: RunId | null,
  queueHeld: boolean,
): boolean {
  if (resumableRunId === null) return queueHeld;
  return !projection.runtimeRequests.some((request) => request.status === "pending");
}

export function deriveThreadRuntime(
  projection: ThreadStructure & Pick<OrchestrationV2ClientThreadProjection, "updatedAt">,
): ThreadRuntimeSummary | null {
  const runtime = deriveThreadStructureRuntime(projection);
  return runtime === null
    ? null
    : { ...runtime, updatedAt: DateTime.formatIso(projection.updatedAt) };
}

/** The runtime summary a thread's structure determines: all of it but `updatedAt`. */
export function deriveThreadStructureRuntime(
  projection: ThreadStructure,
): ThreadStructureRuntime | null {
  const latestRun = deriveLatestThreadRun(projection);
  const providerSession = projection.providerSessions.findLast(
    (session) => session.providerInstanceId === projection.thread.providerInstanceId,
  );
  const usageLimitedRun = presentedUsageLimitRun(projection);
  const latestRunProjection = presentedLatestRun(projection);
  const activityRun = deriveThreadActivityRun(projection);
  const liveActivityRun = latestMatchingRun(projection, (run) =>
    ACTIVITY_RUN_STATUSES.has(run.status),
  );
  const backgroundWorkHoldsRun = threadBackgroundWorkHoldsCompletion({
    pendingBackgroundTasks: derivePendingBackgroundWork({
      latestRun: latestRunProjection,
      providerThreads: projection.providerThreads,
      turnItems: projection.turnItems,
      activeProviderThreadId: projection.thread.activeProviderThreadId,
      runs: projection.runs,
      pullRequests: projection.thread.pullRequests,
    }),
  });
  // A pull request watch can hold a thread that never ran.
  if (latestRun === null && !backgroundWorkHoldsRun) return null;
  const activeRunId =
    latestMatchingRun(projection, (run) => INTERRUPTIBLE_RUN_STATUSES.has(run.status))?.id ?? null;
  return {
    status: usageLimitedRun
      ? "failed"
      : backgroundWorkHoldsRun && latestRunProjection?.status !== "failed"
        ? "idle"
        : (activityRun?.status ?? "idle"),
    activeRunId,
    activityStartedAt:
      liveActivityRun === null
        ? null
        : DateTime.formatIso(orchestrationV2RunWorkStartedAt(liveActivityRun)),
    providerInstanceId: projection.thread.providerInstanceId,
    providerName: providerSession?.driver ?? null,
    ...threadErrorSummary(
      latestRootProviderFailure(latestRunProjection, projection.turnItems),
      providerSession?.lastError ?? null,
    ),
  };
}

export interface UsageLimitNoticeRows {
  readonly itemIds: ReadonlySet<ThreadStructureTurnItem["id"]>;
  /** Hidden only when its text reads as the provider's limit message; see PROVIDER_LIMIT_NOTICE. */
  readonly providerNoticeItemId: ThreadStructureTurnItem["id"] | null;
}

// Claude Code's own limit messages, such as "You've hit your 5-hour limit · resets 7:10am".
const PROVIDER_LIMIT_NOTICE =
  /^(?:You[’']ve hit your (?:(?:5-hour|session|weekly|usage) )?limit|You[’']re out of extra usage|Claude AI usage limit reached)(?: · resets (?:[1-9]|1[0-2])(?::[0-5]\d)?(?:am|pm)(?: \([A-Za-z0-9_+-]+(?:\/[A-Za-z0-9_+-]+)*\))?)?\.?$/i;

/**
 * The timeline rows that repeat a usage-limit pause while its recovery notice shows: the run's
 * limit failure, Claude's pause notices, and the provider's own limit message. They return to
 * history once another run executes.
 */
export function deriveUsageLimitNoticeRows(
  projection: ThreadStructure,
): UsageLimitNoticeRows | null {
  const runtime = deriveThreadStructureRuntime(projection);
  const run = presentedLatestRun(projection);
  if (runtime?.status !== "failed" || runtime.lastErrorClass !== "usage_limit" || run === null) {
    return null;
  }
  const failure = latestRootProviderFailure(run, projection.turnItems);
  const itemIds = new Set<ThreadStructureTurnItem["id"]>();
  let failedProviderTurnId: ThreadStructureTurnItem["providerTurnId"] = null;
  for (const item of projection.turnItems) {
    if (item.runId !== run.id) continue;
    if (
      item.type === "error" &&
      item.status === "failed" &&
      item.nodeId === run.rootNodeId &&
      item.failure.class === "usage_limit"
    ) {
      itemIds.add(item.id);
      if (item.failure === failure) failedProviderTurnId = item.providerTurnId;
    }
  }
  let providerNotice: ThreadStructureTurnItem | null = null;
  if (failedProviderTurnId !== null) {
    for (const item of projection.turnItems) {
      if (item.runId !== run.id || item.providerTurnId !== failedProviderTurnId) continue;
      if (
        item.type === "system_notice" &&
        item.nodeId === run.rootNodeId &&
        item.parentItemId === null &&
        item.nativeItemRef?.driver === "claudeAgent" &&
        item.nativeItemRef.nativeId?.startsWith(`usage-limit:${failedProviderTurnId}:`) === true
      ) {
        itemIds.add(item.id);
      }
      if (
        item.type === "assistant_message" &&
        item.parentItemId === null &&
        (providerNotice === null || item.ordinal > providerNotice.ordinal)
      ) {
        providerNotice = item;
      }
    }
  }
  return { itemIds, providerNoticeItemId: providerNotice?.id ?? null };
}

export function withoutUsageLimitNoticeRows<
  Row extends OrchestrationV2ClientThreadProjection["visibleTurnItems"][number],
>(rows: ReadonlyArray<Row>, notice: UsageLimitNoticeRows | null): ReadonlyArray<Row> {
  if (notice === null) return rows;
  const hidden = ({ item }: Row) =>
    notice.itemIds.has(item.id) ||
    (item.id === notice.providerNoticeItemId &&
      item.type === "assistant_message" &&
      PROVIDER_LIMIT_NOTICE.test(item.text.trim()));
  return rows.some(hidden) ? rows.filter((row) => !hidden(row)) : rows;
}

/** Whether a usage-limit recovery holds the thread's snooze, so its notice offers Wake now. */
export function limitRecoveryOwnsSnooze(input: {
  readonly runId: RunId | null | undefined;
  readonly resetAt: string | null | undefined;
  readonly recovery: OrchestrationV2LimitRecovery | null | undefined;
  readonly snoozedUntil: string | null | undefined;
}): boolean {
  const { runId, resetAt, recovery, snoozedUntil } = input;
  return (
    recovery?.snooze === true &&
    runId != null &&
    recovery.runId === runId &&
    resetAt != null &&
    recovery.resetAt === resetAt &&
    snoozedUntil != null &&
    Date.parse(snoozedUntil) === Date.parse(resetAt)
  );
}

export function threadRuntimeHasInterruptibleRun(
  runtime: ThreadStructureRuntime | null | undefined,
): boolean {
  return (
    threadRuntimeIsActive(runtime) &&
    runtime?.activeRunId !== null &&
    runtime?.activeRunId !== undefined
  );
}

type BackgroundWorkKind = OrchestrationV2PendingBackgroundTask["kind"];

const BACKGROUND_WORK_KINDS: Record<
  BackgroundWorkKind,
  { readonly order: number; readonly singular: string; readonly plural: string }
> = {
  subagent: { order: 0, singular: "subagent", plural: "subagents" },
  command: { order: 1, singular: "command", plural: "commands" },
  monitor: { order: 2, singular: "monitor", plural: "monitors" },
  background_task: { order: 3, singular: "background task", plural: "background tasks" },
};

/** "subagent", "background task": a kind of background work as a singular noun. */
export const backgroundWorkKindNoun = (kind: BackgroundWorkKind): string =>
  BACKGROUND_WORK_KINDS[kind].singular;

export interface RunStopPresentation {
  /** `unresponsive`: the provider did not confirm the stop in time, so Force stop is offered. */
  readonly state: "stopping" | "unresponsive";
  readonly runId: ThreadStructure["runs"][number]["id"];
  readonly requestedAt: string;
  /** The run already ended; the Stop targeted its background work. */
  readonly background: boolean;
}

/**
 * A Stop the provider has not finished yet. It stays `stopping` while the agent winds down,
 * since some providers confirm the request before the turn actually ends. On a run that
 * already ended, only an unanswered Stop of its background work counts.
 */
export function presentRunStop(
  projection: Pick<ThreadStructure, "runs" | "turnItems">,
): RunStopPresentation | null {
  let active: ThreadStructure["runs"][number] | null = null;
  let latest: ThreadStructure["runs"][number] | null = null;
  for (const candidate of projection.runs) {
    // Queued follow-ups never ran, so they hold no Stop of their own.
    if (candidate.status !== "queued" && candidate.ordinal > (latest?.ordinal ?? -1))
      latest = candidate;
    if (
      INTERRUPTIBLE_RUN_STATUSES.has(candidate.status) &&
      candidate.ordinal > (active?.ordinal ?? -1)
    )
      active = candidate;
  }
  const run = active ?? latest;
  if (run === null) return null;
  let request:
    | Extract<ThreadStructure["turnItems"][number], { type: "run_interrupt_request" }>
    | undefined;
  for (const item of projection.turnItems) {
    if (item.runId !== run.id) continue;
    if (item.type === "run_interrupt_result") return null;
    if (item.type === "run_interrupt_request") request = item;
  }
  if (request === undefined || (active === null && request.unresponsiveAt === undefined))
    return null;
  return {
    state: request.unresponsiveAt === undefined ? "stopping" : "unresponsive",
    runId: run.id,
    requestedAt: DateTime.formatIso(request.startedAt ?? request.updatedAt),
    background: active === null,
  };
}

export interface PendingBackgroundWorkItem {
  readonly taskId: string;
  readonly kind: BackgroundWorkKind;
  readonly label: string;
  readonly childThreadId: ThreadId | undefined;
  readonly environmentId?: EnvironmentId | undefined;
}

export interface PendingBackgroundWorkPresentation {
  readonly title: string;
  readonly items: ReadonlyArray<PendingBackgroundWorkItem>;
  readonly waiting: boolean;
  readonly groups: ReadonlyArray<PendingDelegatedTaskGroup>;
}

interface DelegatedTaskGroupSource {
  readonly thread: Pick<ThreadStructure["thread"], "archivedAt" | "deletedAt">;
  readonly turnItems: ThreadStructure["turnItems"];
  readonly runs: ReadonlyArray<Pick<OrchestrationV2Run, "id" | "status" | "delegatedCompletion">>;
  readonly subagents: ReadonlyArray<
    Pick<
      OrchestrationV2Subagent,
      | "id"
      | "runId"
      | "origin"
      | "title"
      | "status"
      | "childThreadId"
      | "remoteChild"
      | "completionGroup"
    >
  >;
}

export interface PendingDelegatedTaskGroup {
  readonly runId: RunId;
  readonly done: number;
  readonly total: number;
  readonly items: ReadonlyArray<PendingBackgroundWorkItem>;
}

/** Completion counts for named task groups of ended parent turns that still have work to finish. */
export function derivePendingDelegatedTaskGroups(
  projection: DelegatedTaskGroupSource,
): ReadonlyArray<PendingDelegatedTaskGroup> {
  if (projection.thread.archivedAt !== null || projection.thread.deletedAt !== null) return [];
  const endedRunIds = new Set<RunId>();
  for (const run of projection.runs) {
    if (
      (run.status === "completed" ||
        run.status === "failed" ||
        run.status === "cancelled" ||
        run.status === "interrupted" ||
        run.status === "rolled_back") &&
      (run.delegatedCompletion === undefined || run.delegatedCompletion.disposition === "open")
    )
      endedRunIds.add(run.id);
  }
  if (endedRunIds.size === 0) return [];
  const groups = new Map<
    string,
    { readonly runId: RunId; readonly tasks: Array<DelegatedTaskGroupSource["subagents"][number]> }
  >();
  for (const task of projection.subagents) {
    if (
      task.origin !== "app_owned" ||
      task.runId === null ||
      task.completionGroup === undefined ||
      !endedRunIds.has(task.runId)
    )
      continue;
    const key = JSON.stringify([task.runId, task.completionGroup]);
    const group = groups.get(key) ?? { runId: task.runId, tasks: [] };
    group.tasks.push(task);
    groups.set(key, group);
  }
  const taskIds = new Map(
    projection.turnItems
      .filter((item) => item.type === "subagent")
      .map((item) => [item.subagentId, item.nativeItemRef?.nativeId || item.id]),
  );
  return Array.from(groups.values(), ({ runId, tasks }) => {
    const pending = tasks.filter((task) => !isTerminalSubagentStatus(task.status));
    return {
      runId,
      done: tasks.length - pending.length,
      total: tasks.length,
      items: pending.map((task): PendingBackgroundWorkItem => ({
        taskId: taskIds.get(task.id) ?? task.id,
        kind: "subagent",
        label: formatSubagentDisplayTitle(task.title ?? "").trim() || "subagent",
        childThreadId: task.remoteChild?.threadId ?? task.childThreadId ?? undefined,
        environmentId: task.remoteChild?.environmentId,
      })),
    };
  }).filter((group) => group.items.length > 0);
}

function joinWithAnd(parts: ReadonlyArray<string>): string {
  if (parts.length <= 1) return parts.join("");
  return `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

// The Claude adapter forces a stuck query closed after 10 seconds.
export const BACKGROUND_WORK_STOP_RETRY_AFTER_MS = 10_000;

export interface BackgroundWorkStopRequest {
  readonly threadKey: string;
  readonly taskIds: ReadonlyArray<string>;
  readonly retryAt: number | null;
}

/** Acceptance does not end the tasks, so an accepted Stop stays pending while they are listed. */
export function isBackgroundWorkStopPending(
  request: BackgroundWorkStopRequest | null,
  threadKey: string,
  tasks: ReadonlyArray<Pick<OrchestrationV2PendingBackgroundTask, "taskId">>,
  retryExpired: boolean,
): boolean {
  if (request === null || request.threadKey !== threadKey || retryExpired) return false;
  return request.retryAt === null || tasks.some((task) => request.taskIds.includes(task.taskId));
}

export function presentPendingBackgroundWork(
  tasks: ReadonlyArray<OrchestrationV2PendingBackgroundTask>,
  groups: ReadonlyArray<PendingDelegatedTaskGroup> = [],
): PendingBackgroundWorkPresentation | null {
  if (groups.length > 0) {
    const groupedItems = groups.flatMap((group) => group.items);
    const groupedIds = new Set(groupedItems.map((item) => item.taskId));
    const remaining = presentPendingBackgroundWork(
      tasks.filter((task) => !groupedIds.has(task.taskId)),
    );
    const done = groups.reduce((count, group) => count + group.done, 0);
    const total = groups.reduce((count, group) => count + group.total, 0);
    const names = groupedItems
      .slice(0, 2)
      .map((item) => item.label)
      .join(", ");
    const extra = groupedItems.length > 2 ? ` +${groupedItems.length - 2}` : "";
    const titles = [`${done} of ${total} done · waiting on ${names}${extra}`];
    if (remaining !== null) titles.push(remaining.title);
    return {
      title: titles.join(" · "),
      items: [...groupedItems, ...(remaining?.items ?? [])],
      waiting: true,
      groups,
    };
  }
  if (tasks.length === 0) return null;
  const waiting = threadBackgroundWorkHoldsCompletion({ pendingBackgroundTasks: tasks });
  const items = tasks
    .map((task): PendingBackgroundWorkItem => {
      const description = task.description?.trim();
      const label =
        description === undefined
          ? undefined
          : task.kind === "subagent"
            ? formatSubagentDisplayTitle(description).trim()
            : task.kind === "command" || task.kind === "monitor"
              ? commandDisplayText(description)
              : description;
      return {
        taskId: task.taskId,
        kind: task.kind,
        label:
          label === undefined || label.length === 0
            ? BACKGROUND_WORK_KINDS[task.kind].singular
            : label,
        childThreadId: task.kind === "subagent" ? task.childThreadId : undefined,
      };
    })
    // `map` returned a new array; Hermes has no `toSorted`.
    .sort(
      (left, right) =>
        BACKGROUND_WORK_KINDS[left.kind].order - BACKGROUND_WORK_KINDS[right.kind].order,
    );
  const [only] = items;
  if (items.length === 1 && only !== undefined) {
    const noun = BACKGROUND_WORK_KINDS[only.kind].singular;
    const named = only.label !== noun;
    const title = named
      ? `${waiting ? `Waiting on ${noun}` : "Running"} · ${only.label}`
      : waiting
        ? `Waiting on a ${noun}`
        : `Running a ${noun}`;
    return { title, items, waiting, groups };
  }
  const counts = new Map<BackgroundWorkKind, number>();
  for (const item of items) counts.set(item.kind, (counts.get(item.kind) ?? 0) + 1);
  const countLabels = Array.from(counts, ([kind, count]) => {
    const { singular, plural } = BACKGROUND_WORK_KINDS[kind];
    return `${count} ${count === 1 ? singular : plural}`;
  });
  return {
    title: `${waiting ? "Waiting on" : "Running"} ${joinWithAnd(countLabels)}`,
    items,
    waiting,
    groups,
  };
}

export interface ThreadWaitPresentation {
  /** Short enough for a list row, such as "Waiting on subagent". */
  readonly label: `Waiting on ${string}`;
  /** Names what is awaited, for tooltips and accessible labels. */
  readonly detail: string;
}

/** Titles of threads the client holds; unknown threads fall back to their task's own text. */
export type ThreadWaitTitleLookup = (threadId: ThreadId) => string | null | undefined;

interface ThreadWaitSource {
  readonly runtime: Pick<ThreadRuntimeSummary, "status"> | null;
  readonly blockedOnThreadWait?: boolean | undefined;
  readonly awaitedThreads?: EnvironmentThreadShell["awaitedThreads"] | undefined;
  readonly pendingBackgroundTasks: EnvironmentThreadShell["pendingBackgroundTasks"];
}

interface WaitNoun {
  readonly singular: string;
  readonly plural: string;
  /** The detail for one named item. */
  readonly named: (name: string) => string;
}

const quoted = (name: string) => `\u201C${name}\u201D`;

const nounFor = (singular: string, plural: string): WaitNoun => ({
  singular,
  plural,
  named: (name) => `Waiting on ${singular} ${quoted(name)}`,
});

const PULL_REQUEST_CHECKS_NOUN: WaitNoun = {
  singular: "PR checks",
  plural: "PR checks",
  named: (name) => `Waiting on checks for ${name}`,
};

/** "Waiting on 2 subagents: “A”, “B” and 1 more" from the names the client could find. */
function presentWaitItems(
  items: ReadonlyArray<{ readonly noun: WaitNoun; readonly name: string | null }>,
): ThreadWaitPresentation | null {
  const [only] = items;
  if (only === undefined) return null;
  if (items.length === 1) {
    return {
      label: `Waiting on ${only.noun.singular}`,
      detail:
        only.name === null
          ? `Waiting for the ${only.noun.singular} to finish`
          : only.noun.named(only.name),
    };
  }
  const counts = new Map<WaitNoun, number>();
  for (const item of items) counts.set(item.noun, (counts.get(item.noun) ?? 0) + 1);
  const countLabel = (noun: WaitNoun, count: number) =>
    `${count} ${count === 1 ? noun.singular : noun.plural}`;
  const [sole] = counts.size === 1 ? counts.keys() : [];
  const names = items.flatMap((item) => (item.name === null ? [] : [quoted(item.name)]));
  const unnamed = items.length - names.length;
  const nameList =
    names.length === 0
      ? ""
      : `: ${joinWithAnd(unnamed === 0 ? names : [...names, `${unnamed} more`])}`;
  return {
    label: `Waiting on ${sole === undefined ? `${items.length} tasks` : countLabel(sole, items.length)}`,
    detail: `Waiting on ${joinWithAnd(Array.from(counts, ([noun, count]) => countLabel(noun, count)))}${nameList}`,
  };
}

/** The threads `presentThreadWait` can name, for clients to look their titles up. */
export function threadWaitThreadIds(
  thread: Pick<ThreadWaitSource, "awaitedThreads" | "pendingBackgroundTasks">,
): ReadonlyArray<ThreadId> {
  return [
    ...(thread.awaitedThreads ?? []).map((entry) => entry.threadId),
    ...thread.pendingBackgroundTasks.flatMap((task) =>
      task.kind === "subagent" && task.childThreadId !== undefined ? [task.childThreadId] : [],
    ),
  ];
}

/**
 * What a waiting thread waits on: the threads its blocked run named, or the background work that
 * holds its completion. Null when it waits on nothing. "Waiting on you" is a different state.
 */
export function presentThreadWait(
  thread: ThreadWaitSource,
  threadTitle: ThreadWaitTitleLookup = () => null,
): ThreadWaitPresentation | null {
  const titleOf = (threadId: ThreadId | undefined) => {
    const title = threadId === undefined ? null : threadTitle(threadId)?.trim();
    return title ? title : null;
  };
  if (thread.runtime?.status === "running" && thread.blockedOnThreadWait === true) {
    const awaited = thread.awaitedThreads ?? [];
    // Older servers, and waits on a thread in a linked environment, name nothing here.
    if (awaited.length === 0) {
      return { label: "Waiting on a thread", detail: "Waiting for another thread to finish" };
    }
    const subagent = nounFor("subagent", "subagents");
    const other = nounFor("thread", "threads");
    return presentWaitItems(
      awaited.map((entry) => ({
        noun: entry.delegated ? subagent : other,
        name: titleOf(entry.threadId),
      })),
    );
  }
  const holding = threadBackgroundTasksHoldingCompletion(thread);
  const presentation = presentPendingBackgroundWork(holding);
  if (presentation === null) return null;
  const nouns = new Map<BackgroundWorkKind, WaitNoun>();
  return presentWaitItems(
    presentation.items.map((item) => {
      const task = holding.find((candidate) => candidate.taskId === item.taskId);
      if (task !== undefined && isPullRequestWatchTask(task)) {
        const pullRequest = /pull request #\d+/u.exec(task.description ?? "")?.[0] ?? null;
        return { noun: PULL_REQUEST_CHECKS_NOUN, name: pullRequest };
      }
      const kind = BACKGROUND_WORK_KINDS[item.kind];
      const noun = nouns.get(item.kind) ?? nounFor(kind.singular, kind.plural);
      nouns.set(item.kind, noun);
      return {
        noun,
        name: titleOf(item.childThreadId) ?? (item.label === kind.singular ? null : item.label),
      };
    }),
  );
}

export interface ProviderGoalPresentation {
  readonly title: string;
  readonly objective: string;
  readonly usage: string | null;
  readonly canResume: boolean;
}

const PROVIDER_GOAL_TITLES: Record<OrchestrationV2ProviderGoal["status"], string> = {
  active: "Pursuing goal",
  paused: "Goal paused",
  blocked: "Goal blocked",
  usage_limited: "Goal hit a usage limit",
  budget_limited: "Goal reached its token budget",
  complete: "Goal complete",
};

function formatGoalTokens(tokens: number): string {
  if (tokens < 1_000) return `${tokens}`;
  const thousands = Math.round(tokens / 1_000);
  if (thousands < 1_000) return `${thousands}k`;
  return `${(tokens / 1_000_000).toFixed(1).replace(/\.0$/, "")}m`;
}

export function presentProviderGoal(
  goal: OrchestrationV2ProviderGoal,
  working: boolean,
): ProviderGoalPresentation {
  const usage: Array<string> = [];
  if (goal.tokensUsed !== undefined && goal.tokensUsed > 0) {
    usage.push(
      goal.tokenBudget == null
        ? `${formatGoalTokens(goal.tokensUsed)} tokens`
        : `${formatGoalTokens(goal.tokensUsed)} / ${formatGoalTokens(goal.tokenBudget)} tokens`,
    );
  }
  if (goal.timeUsedSeconds !== undefined && goal.timeUsedSeconds >= 60) {
    usage.push(formatDuration(goal.timeUsedSeconds * 1_000));
  }
  if (goal.checks !== undefined && goal.checks > 0) {
    usage.push(`${goal.checks} ${goal.checks === 1 ? "check" : "checks"}`);
  }
  return {
    title: goal.status === "active" && !working ? "Goal set" : PROVIDER_GOAL_TITLES[goal.status],
    objective: goal.objective,
    usage: usage.length === 0 ? null : usage.join(" · "),
    canResume: goal.status !== "active" && goal.status !== "complete",
  };
}

export function notificationChildThreadId(
  source: OrchestrationV2NotificationSource,
): ThreadId | undefined {
  switch (source.kind) {
    case "subagent":
    case "delegated_task":
      return source.childThreadId;
    case "thread_reply":
      return source.threadId;
    case "thread_replies":
    case "command":
    case "monitor":
    case "background_task":
    case "system":
      return undefined;
    default:
      source satisfies never;
      return undefined;
  }
}
