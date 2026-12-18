import type {
  ModelSelection,
  OrchestrationV2ContextCarry,
  OrchestrationV2ContextHandoff,
  OrchestrationV2ModelSwitch,
  OrchestrationV2ProviderSwitchError,
  OrchestrationV2ProviderSwitchPreview,
  OrchestrationV2ProviderSwitchProvisional,
  OrchestrationV2ProviderSwitchSizing,
  OrchestrationV2Run,
  OrchestrationV2TurnItem,
  ProviderInstanceId,
  ProviderThreadId,
  ServerProvider,
  ServerProviderModel,
} from "@weave/contracts";
import {
  getModelSelectionStringOptionValue,
  getProviderOptionCurrentValue,
} from "@weave/shared/model";
import {
  followsCurrentConversation,
  queuedRunsInDeliveryOrder,
} from "@weave/shared/queuedRunOrder";
import { formatContextWindowTokens } from "@weave/shared/usageFormat";

import { isReasoningSelect } from "./modelTraits.ts";
import type { ThreadStructure } from "./state/models.ts";
import { REASONING_EFFORT_OPTION_IDS } from "./state/threadExecution.ts";

export type HandoffTimelineRun = Pick<
  OrchestrationV2Run,
  "id" | "ordinal" | "providerInstanceId" | "modelSelection"
>;

export type HandoffEndpoints = ReturnType<typeof resolveHandoffEndpoints>;

export interface PendingHandoffOptions {
  readonly contextCarryMoves?: boolean;
  readonly projectWorkspaceRoot?: string | null;
}

export function resolvePendingHandoff(
  projection:
    | (Pick<ThreadStructure, "runs" | "messages" | "visibleTurnItems"> &
        Partial<
          Pick<
            ThreadStructure,
            "thread" | "providerThreads" | "providerSessions" | "checkpointScopes"
          >
        >)
    | null
    | undefined,
  selection: ModelSelection | null | undefined,
  providers: ReadonlyArray<ServerProvider>,
  options?: PendingHandoffOptions,
): HandoffEndpoints | null {
  // A thread with an empty timeline has nothing to hand off. Any loaded row
  // counts: paging can leave a window of only tool rows.
  if (!projection?.visibleTurnItems.length || selection == null) return null;
  // Queued runs execute in delivery order before the next send, so the last queued run that picks
  // a model is the source; runs that follow the current conversation inherit whatever ran before
  // them. Otherwise the latest started run (or starting handoff run) is the source.
  const queuedRuns = queuedRunsInDeliveryOrder(projection);
  const lastQueued = queuedRuns.findLast(
    (run) =>
      !followsCurrentConversation(
        projection.messages.find((candidate) => candidate.id === run.userMessageId),
      ),
  );
  const lastStartedRun = projection.runs.findLast(
    (run) =>
      run.status !== "rolled_back" &&
      (run.startedAt !== null || (run.status === "starting" && run.contextHandoffId !== null)),
  );
  const from = lastQueued?.modelSelection ?? lastStartedRun?.modelSelection;
  if (from !== undefined) {
    const source = providers.find((provider) => provider.instanceId === from.instanceId);
    const target = providers.find((provider) => provider.instanceId === selection.instanceId);
    const needsHandoff =
      from.instanceId !== selection.instanceId &&
      (source?.continuation?.groupKey === undefined ||
        source.driver !== target?.driver ||
        source.continuation.groupKey !== target.continuation?.groupKey);
    if (needsHandoff) return { from: [from], to: selection };
  }
  if (options?.contextCarryMoves !== true) return null;
  const targetCwd = projection.thread?.worktreePath ?? options.projectWorkspaceRoot ?? null;
  if (from !== undefined && targetCwd !== null && queuedRuns.length === 0) {
    const activeProviderThreadId =
      lastStartedRun?.providerThreadId ?? projection.thread?.activeProviderThreadId ?? null;
    const activeProviderThread =
      activeProviderThreadId === null
        ? undefined
        : projection.providerThreads?.find((candidate) => candidate.id === activeProviderThreadId);
    const activeConversationCwd =
      activeProviderThreadId === null
        ? undefined
        : (projection.checkpointScopes?.findLast(
            (scope) =>
              scope.kind === "root_run" && scope.providerThreadId === activeProviderThreadId,
          )?.cwd ??
          projection.providerSessions?.find(
            (session) => session.id === activeProviderThread?.providerSessionId,
          )?.cwd ??
          activeProviderThread?.nativeMetadata?.restoredCwd);
    if (activeConversationCwd !== undefined && activeConversationCwd !== targetCwd) {
      return { from: [from], to: selection };
    }
  }
  if (projection.thread?.historyOrigin === "v1_import") {
    const hasInFlightRun = projection.runs.some(
      (run) =>
        run.status === "preparing" ||
        run.status === "queued" ||
        run.status === "starting" ||
        run.status === "running",
    );
    const hasDeliveredRun = projection.runs.some(
      (run) =>
        run.status !== "rolled_back" &&
        (run.status === "completed" ||
          run.status === "running" ||
          run.status === "queued" ||
          (run.status === "starting" && run.contextHandoffId !== null) ||
          (run.status === "interrupted" && run.startedAt !== null)),
    );
    const hasPendingImportCarry =
      !hasInFlightRun && projection.thread.pendingContextCarry !== undefined;
    if (!hasDeliveredRun || hasPendingImportCarry) {
      const activeProviderThread =
        projection.thread.activeProviderThreadId === null
          ? undefined
          : projection.providerThreads?.find(
              (candidate) => candidate.id === projection.thread!.activeProviderThreadId,
            );
      const sourceProvider =
        activeProviderThread === undefined
          ? undefined
          : providers.find(
              (provider) => provider.instanceId === activeProviderThread.providerInstanceId,
            );
      const targetProvider = providers.find(
        (provider) => provider.instanceId === selection.instanceId,
      );
      const restoredCwd = activeProviderThread?.nativeMetadata?.restoredCwd;
      const restoredInDifferentFolder =
        restoredCwd !== undefined && targetCwd !== null && restoredCwd !== targetCwd;
      const reusesImportedSession =
        activeProviderThread !== undefined &&
        !restoredInDifferentFolder &&
        (activeProviderThread.providerInstanceId === selection.instanceId ||
          (sourceProvider?.continuation?.groupKey !== undefined &&
            sourceProvider.driver === targetProvider?.driver &&
            sourceProvider.continuation.groupKey === targetProvider?.continuation?.groupKey));
      const holdsImportedHistory =
        reusesImportedSession &&
        activeProviderThread.nativeThreadRef != null &&
        (activeProviderThread.driver === "acpRegistry" ||
          activeProviderThread.nativeMetadata?.importedHistory === true);
      if (!holdsImportedHistory) {
        return { from: [], to: selection };
      }
    }
  }
  return null;
}

/**
 * The carry shown and sent for a pending handoff: the draft's explicit choice, else the thread's
 * pending carry from a machine move, degrading `summary` to `whole` when the server does not
 * advertise `contextCarrySummary`. Returns undefined when nothing is pending.
 */
export function resolvePendingContextCarry(input: {
  readonly pendingHandoff: HandoffEndpoints | null;
  readonly draftCarry: OrchestrationV2ContextCarry | undefined;
  readonly threadPendingCarry: OrchestrationV2ContextCarry | undefined;
  readonly summaryAvailable: boolean;
}): OrchestrationV2ContextCarry | undefined {
  if (input.pendingHandoff === null) return undefined;
  const chosen = input.draftCarry ?? input.threadPendingCarry;
  if (chosen === undefined) return undefined;
  if (chosen.mode === "summary" && !input.summaryAvailable) {
    return { mode: "whole" };
  }
  return chosen;
}

export interface PendingHandoffRevealState {
  readonly threadKey: string;
  readonly ready: boolean;
  readonly pending: boolean;
}

/**
 * Whether a newly pending handoff on the same ready thread should scroll into view. Returns false
 * on thread switches, initial hydration, and while the handoff stays pending so the user is not
 * yanked back after scrolling away.
 */
export function shouldRevealPendingHandoff(
  previous: PendingHandoffRevealState,
  current: PendingHandoffRevealState,
): boolean {
  return (
    previous.threadKey === current.threadKey &&
    previous.ready &&
    current.ready &&
    !previous.pending &&
    current.pending
  );
}

export function resolveHandoffEndpoints(
  item: Pick<
    Extract<OrchestrationV2TurnItem, { type: "handoff" }>,
    "runId" | "fromModelSelections" | "fromProviderInstanceIds" | "toModel" | "toProviderInstanceId"
  >,
  runs: ReadonlyArray<HandoffTimelineRun>,
) {
  const handoffRun = item.runId === null ? undefined : runs.find((run) => run.id === item.runId);
  const toModel =
    item.toModel ??
    (handoffRun !== undefined && handoffRun.providerInstanceId === item.toProviderInstanceId
      ? handoffRun.modelSelection.model
      : undefined);
  const fromEndpoints: ReadonlyArray<{
    readonly instanceId: ProviderInstanceId;
    readonly model?: string | undefined;
  }> =
    item.fromModelSelections !== undefined && item.fromModelSelections.length > 0
      ? item.fromModelSelections
      : item.fromProviderInstanceIds.map((instanceId) => ({
          instanceId,
          model: latestRunModelBefore(runs, instanceId, handoffRun?.ordinal),
        }));
  return { from: fromEndpoints, to: { instanceId: item.toProviderInstanceId, model: toModel } };
}

function latestRunModelBefore(
  runs: ReadonlyArray<HandoffTimelineRun>,
  instanceId: ProviderInstanceId,
  beforeOrdinal: number | undefined,
): string | undefined {
  let latest: HandoffTimelineRun | undefined;
  for (const run of runs) {
    if (run.providerInstanceId !== instanceId) continue;
    if (beforeOrdinal !== undefined && run.ordinal >= beforeOrdinal) continue;
    if (latest === undefined || run.ordinal > latest.ordinal) latest = run;
  }
  return latest?.modelSelection.model;
}

export interface ModelSwitchChange {
  readonly modelChanged: boolean;
  /** Effort labels, set only when the effort changed. */
  readonly effort: { readonly from: string; readonly to: string } | null;
}

/**
 * What a recorded model switch visibly changed, or null when it changed neither the model nor the
 * effort. The composer omits an untouched effort, so an unset effort reads as the model's default.
 */
export function resolveModelSwitchChange(
  { from, to }: OrchestrationV2ModelSwitch,
  providers: ReadonlyArray<ServerProvider>,
): ModelSwitchChange | null {
  const modelsOf = (selection: ModelSelection) =>
    providers.find((provider) => provider.instanceId === selection.instanceId)?.models;
  const fromEffort = resolveEffort(from, modelsOf(from));
  const toEffort = resolveEffort(to, modelsOf(to));
  const modelChanged = from.model !== to.model;
  const effort =
    fromEffort && toEffort && fromEffort.value !== toEffort.value
      ? { from: fromEffort.label, to: toEffort.label }
      : null;
  return modelChanged || effort ? { modelChanged, effort } : null;
}

/** The composer's reasoning control for the model; stated values only when the catalog lacks it. */
function resolveEffort(
  selection: ModelSelection,
  models: ReadonlyArray<ServerProviderModel> | undefined,
): { readonly value: string; readonly label: string } | undefined {
  const model = models?.find((candidate) => candidate.slug === selection.model);
  if (model === undefined) {
    // Pi states its effort as `thinking`; the catalog would otherwise mark it a reasoning control.
    const value = [...REASONING_EFFORT_OPTION_IDS, "thinking"]
      .map((id) => getModelSelectionStringOptionValue(selection, id))
      .find((candidate) => candidate !== undefined);
    return value === undefined ? undefined : { value, label: value };
  }
  const descriptor = model.capabilities?.optionDescriptors?.find(isReasoningSelect);
  if (descriptor === undefined) return undefined;
  const value =
    getModelSelectionStringOptionValue(selection, descriptor.id) ??
    getProviderOptionCurrentValue(descriptor, selection);
  if (typeof value !== "string") return undefined;
  return { value, label: descriptor.options.find((option) => option.id === value)?.label ?? value };
}

/** The `recent` carry sizes clients offer, smallest first. */
export const RECENT_CARRY_TOKEN_PRESETS = [32_000, 64_000, 128_000, 256_000, 512_000] as const;

/**
 * The carries a provider switch offers, in menu order; `recent` opens the token presets. Clients
 * hide `summary` unless the server advertises `contextCarrySummary`.
 */
export const CONTEXT_CARRY_CHOICES = [
  {
    mode: "whole",
    label: "Whole conversation",
    detail: "Every saved message and command result. Says so if anything is left out.",
  },
  {
    mode: "messages",
    label: "Messages first",
    detail: "Messages before command output, as much as fits.",
  },
  {
    mode: "summary",
    label: "Summary",
    detail: "A concise summary of the conversation so far.",
  },
  {
    mode: "recent",
    label: "Recent",
    detail: `${RECENT_CARRY_TOKEN_PRESETS.map(formatContextWindowTokens).join(" · ")} tokens`,
  },
] as const satisfies ReadonlyArray<{
  readonly mode: OrchestrationV2ContextCarry["mode"];
  readonly label: string;
  readonly detail: string;
}>;

/** A carry's name on the pending row's control; no choice reads as the whole conversation. */
export function contextCarryLabel(carry: OrchestrationV2ContextCarry | undefined): string {
  switch (carry?.mode) {
    case undefined:
    case "whole":
      return "Whole conversation";
    case "messages":
      return "Messages first";
    case "summary":
      return "Summary";
    case "recent":
      return `Last ${formatContextWindowTokens(carry.tokens)} tokens`;
  }
}

/**
 * A handoff row's carry line in parts that clients join with " · "; null without `carry`, as from
 * an older server. A carry that fell back says so first, and its row takes the danger tone.
 * @example describeHandoffCarry(item)?.join(" · "); // "Last 32k tokens · 58 of 214 items"
 */
export function describeHandoffCarry(
  item: Pick<Extract<OrchestrationV2TurnItem, { type: "handoff" }>, "status" | "carry">,
): ReadonlyArray<string> | null {
  const carry = item.carry;
  if (carry === undefined) return null;
  const covered = countOf(carry.coveredItems, "item");
  const omitted = carry.omittedItems ?? 0;
  if (carry.mode === "summary" && item.status === "running") return [`Summarizing ${covered}…`];
  const label =
    carry.mode === "recent"
      ? carry.recentTokens === undefined
        ? "Recent conversation"
        : `Last ${formatContextWindowTokens(carry.recentTokens)} tokens`
      : contextCarryLabel({ mode: carry.mode });
  const toolItems = carry.omittedToolItems ?? 0;
  const leftOut =
    carry.mode === "recent" && carry.fellBack !== true
      ? [`left out ${countOf(omitted, "older item")}`]
      : [
          ...(toolItems > 0 ? [`left out ${countOf(toolItems, "tool result")}`] : []),
          ...(omitted > toolItems ? [`left out ${countOf(omitted - toolItems, "message")}`] : []),
        ];
  const fallbackLead =
    carry.mode === "summary"
      ? "Couldn't summarize"
      : `${carry.mode === "whole" ? "Whole" : label} didn't fit`;
  return [
    ...(carry.fellBack === true ? [fallbackLead, "carried messages first"] : [label]),
    ...(omitted === 0 ? [covered] : [`${carry.coveredItems - omitted} of ${covered}`, ...leftOut]),
    ...(carry.estimatedTokens === undefined
      ? []
      : [`~${formatContextWindowTokens(carry.estimatedTokens)} tokens`]),
  ];
}

function countOf(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

type ProviderSwitchPreview = OrchestrationV2ProviderSwitchPreview;

export function describeProviderSwitchCoverage(
  preview: Pick<ProviderSwitchPreview, "carry" | "coverage">,
): ReadonlyArray<string> {
  const { coverage, carry } = preview;
  const carried = [
    ...(coverage.carriedMessages === 0 ? [] : [countOf(coverage.carriedMessages, "message")]),
    ...(coverage.carriedToolItems === 0 ? [] : [countOf(coverage.carriedToolItems, "tool result")]),
  ].join(" and ");
  const complete =
    carry.mode === "whole" && !carry.fellBack && !providerSwitchOmitsHistory(preview);
  if (complete && carried !== "") {
    return [
      coverage.carriedMessages + coverage.carriedToolItems === 1
        ? `${carried} fits.`
        : `All ${carried} fit.`,
    ];
  }
  const omitted = [
    ...(coverage.omittedMessages === 0 ? [] : [countOf(coverage.omittedMessages, "message")]),
    ...(coverage.omittedToolItems === 0 ? [] : [countOf(coverage.omittedToolItems, "tool result")]),
  ];
  return [
    ...(carry.fellBack ? ["The requested history did not fit. Using Messages first."] : []),
    carried === "" ? "No saved messages or tool results will be carried." : `Carries ${carried}.`,
    ...(omitted.length === 0 ? [] : [`Leaves out ${omitted.join(" and ")}.`]),
    ...(coverage.unavailableItems === 0
      ? []
      : [`${countOf(coverage.unavailableItems, "item")} could not be read.`]),
  ];
}

export function describeProviderSwitchHistorySize(
  preview: Pick<ProviderSwitchPreview, "carry" | "historyBudgetTokens">,
): string {
  const estimate = preview.carry.estimatedTokens;
  const budget = preview.historyBudgetTokens;
  return [
    estimate === undefined
      ? "History transfer estimate unavailable"
      : `Estimated history transfer: ${formatContextWindowTokens(estimate)} tokens`,
    budget === undefined
      ? "History capacity unavailable"
      : `Available for history: ${formatContextWindowTokens(budget)} tokens`,
  ].join(" · ");
}

/**
 * Whether the thread holds a switch record that is ready but not yet delivered, as one deferred
 * across a compaction or goal command, so the next send carries history even without a pick.
 */
export function hasUndeliveredSwitchHandoff(
  contextHandoffs: ReadonlyArray<
    Pick<OrchestrationV2ContextHandoff, "status" | "history" | "delivery">
  >,
): boolean {
  return contextHandoffs.some(
    (handoff) =>
      handoff.history?.carry !== undefined &&
      handoff.status === "ready" &&
      (handoff.delivery === undefined || handoff.delivery.status === "pending"),
  );
}

/**
 * Whether a pending switch may offer the Summary carry. A summary is generated after the send, so
 * a server that sends only the switch the user approved cannot send one.
 */
export function switchSummaryAvailable(capabilities: {
  readonly contextCarrySummary?: boolean;
  readonly providerSwitchConsent?: boolean;
}): boolean {
  return capabilities.contextCarrySummary === true && capabilities.providerSwitchConsent !== true;
}

/**
 * Whether a ready switch record waits for the provider thread the next send uses. A record left
 * for another provider thread is not carried by this send, as the server decides.
 */
export function threadHasUndeliveredSwitch(input: {
  readonly contextHandoffs: ReadonlyArray<
    Parameters<typeof hasUndeliveredSwitchHandoff>[0][number] & {
      readonly toProviderThreadId: ProviderThreadId;
    }
  >;
  readonly activeProviderThreadId: ProviderThreadId | null;
}): boolean {
  return (
    input.activeProviderThreadId !== null &&
    hasUndeliveredSwitchHandoff(
      input.contextHandoffs.filter(
        (handoff) => handoff.toProviderThreadId === input.activeProviderThreadId,
      ),
    )
  );
}

/** Whether a previewed switch leaves anything out, so the user must choose before it sends. */
export function providerSwitchOmitsHistory(preview: Pick<ProviderSwitchPreview, "coverage">) {
  const { coverage } = preview;
  return coverage.omittedMessages + coverage.omittedToolItems + coverage.unavailableItems > 0;
}

const WINDOW_SOURCE_LABELS = {
  model: "the model's window",
  reported: "the provider's reported window",
  compaction_limit: "the compaction limit",
  default: "a fallback size",
} as const;

/**
 * The destination's window, where its size came from, and how it divides. `provisional` is true
 * when the real window is only known once the destination starts, so the numbers are estimates.
 */
export function describeProviderSwitchWindow(input: {
  readonly sizing: OrchestrationV2ProviderSwitchSizing;
  readonly provisional?: ReadonlyArray<OrchestrationV2ProviderSwitchProvisional> | undefined;
  readonly showHistoryBudget?: boolean;
}) {
  const { sizing } = input;
  const provisional = input.provisional?.includes("model_window") === true;
  const source =
    provisional && sizing.windowSource === "model"
      ? "local model information"
      : WINDOW_SOURCE_LABELS[sizing.windowSource];
  return {
    provisional,
    window: `${formatContextWindowTokens(sizing.windowTokens)} window, from ${source}`,
    parts: [
      `${formatContextWindowTokens(sizing.reserveTokens)} kept for work`,
      `${formatContextWindowTokens(sizing.turnTokens + sizing.nativeTokens)} tokens accounted for outside history`,
      ...(input.showHistoryBudget === false
        ? []
        : [`${formatContextWindowTokens(sizing.budgetTokens)} tokens available for history`]),
    ],
  };
}

/** Why a switch cannot be approved as previewed, and what the user can do instead. */
export function providerSwitchNotApprovableMessage(
  outcome: "insufficient" | "summary" | "uncertain_delivery",
): string {
  switch (outcome) {
    case "insufficient":
      return "The new model has no room for this conversation's history. Choose less history or stay.";
    case "summary":
      return "A summary can't be reviewed before it's sent yet. Choose whole or recent history, or stay.";
    case "uncertain_delivery":
      return "The last handoff to this model wasn't confirmed, so its conversation would be replaced. Stay, or send again once it settles.";
  }
}

/** What a refused approved send means for the user's draft, which is always kept. */
export function providerSwitchRefusalMessage(
  error: Pick<OrchestrationV2ProviderSwitchError, "reason" | "staleReason" | "message">,
): string {
  if (error.reason !== "stale") return error.message;
  switch (error.staleReason) {
    case "draft":
      return "The message changed after the preview. Send again to preview it.";
    case "uncertain_delivery":
      return "The last handoff to this model wasn't confirmed. Send again once it settles.";
    case "reservation":
      return "Another send or preview replaced this one. Send again to preview it.";
    default:
      return "The conversation changed after the preview. Send again to preview it.";
  }
}
