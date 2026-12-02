import type {
  ExecutionEnvironmentCapabilities,
  ModelSelection,
  OrchestrationV2ContextCarry,
  OrchestrationV2ModelSwitch,
  OrchestrationV2Run,
  OrchestrationV2TurnItem,
  ProviderInstanceId,
  ServerProvider,
  ServerProviderModel,
} from "@t3tools/contracts";
import {
  getModelSelectionStringOptionValue,
  getProviderOptionCurrentValue,
} from "@t3tools/shared/model";
import { formatContextWindowTokens } from "@t3tools/shared/usageFormat";

import { isReasoningSelect } from "./modelTraits.ts";
import type { ThreadStructure } from "./state/models.ts";
import { REASONING_EFFORT_OPTION_IDS } from "./state/threadExecution.ts";

export type HandoffTimelineRun = Pick<
  OrchestrationV2Run,
  "id" | "ordinal" | "providerInstanceId" | "modelSelection"
>;

export type HandoffEndpoints = ReturnType<typeof resolveHandoffEndpoints>;

export function resolvePendingHandoff(
  projection: Pick<ThreadStructure, "runs" | "visibleTurnItems"> | null | undefined,
  selection: ModelSelection | null | undefined,
  providers: ReadonlyArray<ServerProvider>,
): HandoffEndpoints | null {
  // A thread with an empty timeline has nothing to hand off. Any loaded row
  // counts: paging can leave a window of only tool rows.
  if (!projection?.visibleTurnItems.length) return null;
  // A handoff whose carry failed delivered nothing, so the switch is still pending and its run is
  // not the source; the row returns so the owner can choose another carry and send again.
  const newestHandoff = projection.visibleTurnItems.findLast(
    (entry) => entry.item.type === "handoff",
  )?.item;
  const failedCarryRunId =
    newestHandoff?.type === "handoff" && newestHandoff.carry?.failure !== undefined
      ? newestHandoff.runId
      : null;
  // The handoff row is committed before the provider starts. Use its destination
  // during startup so the footer does not duplicate the committed handoff.
  const from = projection.runs.findLast(
    (run) =>
      run.status !== "rolled_back" &&
      run.id !== failedCarryRunId &&
      (run.startedAt !== null || (run.status === "starting" && run.contextHandoffId !== null)),
  )?.modelSelection;
  if (from === undefined || selection == null) return null;
  const source = providers.find((provider) => provider.instanceId === from.instanceId);
  const target = providers.find((provider) => provider.instanceId === selection.instanceId);
  const needsHandoff =
    from.instanceId !== selection.instanceId &&
    (source?.continuation?.groupKey === undefined ||
      source.driver !== target?.driver ||
      source.continuation.groupKey !== target.continuation?.groupKey);
  return needsHandoff ? { from: [from], to: selection } : null;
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
 * The carries a provider switch offers, in menu order; `recent` opens the token presets. Summary is
 * left out until servers announce that they can write one.
 */
export const CONTEXT_CARRY_CHOICES = [
  {
    mode: "whole",
    label: "Whole conversation",
    detail: "Everything, including tool output. Stops if it does not fit.",
  },
  {
    mode: "messages",
    label: "Messages first",
    detail: "Every message, then tool output while it fits.",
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
 * The carry a send names while a provider switch is pending: the chosen one, else the whole
 * conversation. Whole goes on the wire because servers carry messages first for a send without a
 * carry. Undefined when no switch is pending or the server cannot honor a carry.
 *
 * @example
 * contextCarryForSend({ pending: true, chosen: undefined, capabilities }); // { mode: "whole" }
 */
export function contextCarryForSend(input: {
  readonly pending: boolean;
  readonly chosen: OrchestrationV2ContextCarry | undefined;
  readonly capabilities: Pick<ExecutionEnvironmentCapabilities, "contextCarry"> | undefined;
}): OrchestrationV2ContextCarry | undefined {
  if (!input.pending || input.capabilities?.contextCarry !== true) return undefined;
  return input.chosen ?? { mode: "whole" };
}

/**
 * The parts of a handoff row's carry line, which clients join with " · ". Null for an item without
 * `carry`, from an older server or record, so the row renders as it did before.
 *
 * @example
 * describeHandoffCarry(item)?.join(" · "); // "Last 32k tokens · 58 of 214 items · left out 156 older items"
 */
export function describeHandoffCarry(
  item: Pick<Extract<OrchestrationV2TurnItem, { type: "handoff" }>, "status" | "carry">,
): ReadonlyArray<string> | null {
  const carry = item.carry;
  if (carry === undefined) return null;
  if (carry.failure === "does_not_fit") {
    return ["Did not fit", "choose Messages first or Recent, then Resume"];
  }
  if (carry.failure === "summary_failed") return ["Summary failed", "choose again, then Resume"];
  const covered = countOf(carry.coveredItems, "item");
  const tokens =
    carry.estimatedTokens === undefined
      ? []
      : [`~${formatContextWindowTokens(carry.estimatedTokens)} tokens`];
  if (carry.mode === "whole") return ["Whole conversation", covered, ...tokens];
  if (carry.mode === "summary") {
    return item.status === "running"
      ? [`Summarizing ${covered}…`]
      : [`Summary of ${covered}`, ...tokens];
  }
  const label =
    carry.mode === "messages"
      ? "Messages first"
      : carry.recentTokens === undefined
        ? "Recent conversation"
        : `Last ${formatContextWindowTokens(carry.recentTokens)} tokens`;
  if (carry.omittedItems === undefined) return [label, covered];
  const delivered = `${carry.coveredItems - carry.omittedItems} of ${covered}`;
  if (carry.mode === "recent") {
    return carry.omittedItems === 0
      ? [label, delivered]
      : [label, delivered, `left out ${countOf(carry.omittedItems, "older item")}`];
  }
  const toolItems = carry.omittedToolItems ?? 0;
  const otherItems = carry.omittedItems - toolItems;
  return [
    label,
    delivered,
    ...(toolItems > 0 ? [`left out ${countOf(toolItems, "tool result")}`] : []),
    ...(otherItems > 0 ? [`left out ${countOf(otherItems, "message")}`] : []),
  ];
}

function countOf(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}
