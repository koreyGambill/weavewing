import {
  type ModelSelection,
  type OrchestrationV2ContextHandoff,
  type OrchestrationV2Run,
  type ServerProvider,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2ProviderTurnTokenUsage,
  type OrchestrationV2ProviderThread,
  type ProviderTurnContextBreakdown,
  type ThreadTokenUsageSnapshot,
} from "@weave/contracts";
import { formatModelSlugName } from "@weave/shared/model";
import { formatContextWindowTokens, formatCount } from "@weave/shared/usageFormat";
import * as DateTime from "effect/DateTime";

import type { EnvironmentThreadShell, ThreadStructure, ThreadStructureTurnItem } from "./models.ts";

function asFiniteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

type NullableContextWindowUsage = {
  readonly [Key in keyof ThreadTokenUsageSnapshot]: undefined extends ThreadTokenUsageSnapshot[Key]
    ? Exclude<ThreadTokenUsageSnapshot[Key], undefined> | null
    : ThreadTokenUsageSnapshot[Key];
};

export type ContextWindowSnapshot = NullableContextWindowUsage & {
  readonly claudeCompactionConfig?: OrchestrationV2ProviderTurnTokenUsage["claudeCompactionConfig"];
  readonly codexCompactionConfig?: OrchestrationV2ProviderTurnTokenUsage["codexCompactionConfig"];
  readonly remainingTokens: number | null;
  readonly usedPercentage: number | null;
  readonly remainingPercentage: number | null;
  readonly updatedAt: string;
};

/**
 * Newest report by timestamp among the active provider thread's turns, since a provider switch leaves
 * the previous provider's report behind. Without an active provider thread, every turn is a candidate.
 */
export function latestProviderTurnTokenUsage(
  turns: ReadonlyArray<Pick<OrchestrationV2ProviderTurn, "providerThreadId" | "tokenUsage">>,
  projection?: Pick<ThreadStructure, "thread" | "contextTransfers"> | null,
  providerThread?: Pick<OrchestrationV2ProviderThread, "id" | "contextUsage"> | null,
): OrchestrationV2ProviderTurnTokenUsage | null {
  let latest: OrchestrationV2ProviderTurnTokenUsage | null = null;
  for (const { providerThreadId, tokenUsage } of turns) {
    if (tokenUsage === undefined) continue;
    if (providerThread != null && providerThreadId !== providerThread.id) continue;
    // Ties go to the later entry, since live upserts append.
    if (latest === null || Date.parse(tokenUsage.updatedAt) >= Date.parse(latest.updatedAt)) {
      latest = tokenUsage;
    }
  }
  if (latest !== null || projection == null || providerThread?.contextUsage != null) return latest;
  const forkedFrom = projection.thread.forkedFrom;
  if (forkedFrom?.type !== "run") return null;
  const inheritedUsage = projection.contextTransfers.find(
    (transfer) =>
      transfer.type === "fork" &&
      transfer.targetThreadId === projection.thread.id &&
      transfer.sourceThreadId === forkedFrom.threadId &&
      transfer.sourcePoint.runId === forkedFrom.runId &&
      transfer.sourceProviderInstanceId === projection.thread.modelSelection.instanceId &&
      (transfer.status === "pending" || transfer.resolution?.strategy === "native_fork"),
  )?.sourceTokenUsage;
  if (inheritedUsage === undefined) return null;
  // A fork can inherit a usage estimate, but its own provider session has not loaded yet.
  const {
    claudeCompactionConfig: _claude,
    codexCompactionConfig: _codex,
    ...usage
  } = inheritedUsage;
  return usage;
}

export function composerContextReading(
  usage: ContextWindowSnapshot | null,
  activeReport: OrchestrationV2ProviderTurnTokenUsage | null,
  turns: ReadonlyArray<
    Pick<OrchestrationV2ProviderTurn, "providerThreadId" | "tokenUsage" | "model">
  >,
  providerThreads: ReadonlyArray<Pick<OrchestrationV2ProviderThread, "id" | "providerInstanceId">>,
  projection?: {
    readonly thread: Pick<ThreadStructure["thread"], "activeProviderThreadId" | "contextRewind">;
    readonly runs: ReadonlyArray<
      Pick<OrchestrationV2Run, "id" | "ordinal" | "providerThreadId" | "freshContext">
    >;
    readonly contextHandoffs: ReadonlyArray<
      Pick<
        OrchestrationV2ContextHandoff,
        "targetRunId" | "toProviderThreadId" | "fromProviderThreadIds" | "status" | "history"
      >
    >;
  } | null,
) {
  let report = activeReport;
  if (usage === null && projection?.thread.activeProviderThreadId != null) {
    const activeId = projection.thread.activeProviderThreadId;
    const latestRun = projection.runs.findLast((run) => run.providerThreadId === activeId);
    const handoff =
      latestRun !== undefined &&
      !latestRun.freshContext &&
      latestRun.ordinal > (projection.thread.contextRewind?.runOrdinal ?? 0)
        ? projection.contextHandoffs.findLast(
            (record) =>
              record.targetRunId === latestRun.id &&
              record.toProviderThreadId === activeId &&
              record.status === "ready" &&
              record.history?.carry !== undefined,
          )
        : undefined;
    if (handoff !== undefined) {
      report = latestProviderTurnTokenUsage(
        turns.filter(
          (turn) =>
            turn.providerThreadId !== activeId &&
            handoff.fromProviderThreadIds.includes(turn.providerThreadId),
        ),
      );
    }
  }
  const turn = report === null ? undefined : turns.findLast((turn) => turn.tokenUsage === report);
  const instanceId = providerThreads.find(
    (thread) => thread.id === turn?.providerThreadId,
  )?.providerInstanceId;
  return {
    usage: usage ?? deriveLatestContextWindowSnapshot([], report),
    model: turn?.model,
    instanceId,
    previous: usage === null && report !== null,
  };
}

export function contextReadingAttribution(
  reading: ReturnType<typeof composerContextReading>,
  selection: Pick<ModelSelection, "model" | "instanceId">,
  providers: ReadonlyArray<Pick<ServerProvider, "instanceId" | "models">>,
  switchPending = false,
): string | null {
  if (reading.usage === null) return null;
  if (
    !switchPending &&
    !reading.previous &&
    (reading.model === undefined || reading.model === selection.model) &&
    (reading.instanceId === undefined || reading.instanceId === selection.instanceId)
  )
    return null;
  if (reading.model === undefined) return "Reporting model unknown";
  const provider = providers.find((entry) => entry.instanceId === reading.instanceId);
  const name = provider?.models.find((model) => model.slug === reading.model)?.name;
  return `Last reported by ${name ?? formatModelSlugName(reading.model)}`;
}

/**
 * The provider's own measurement after the newest settled turn on the active provider thread,
 * or null when no turn there carries one: other providers, and threads from before Claude measured.
 */
export function latestProviderTurnContextBreakdown(
  turns: ReadonlyArray<
    Pick<
      OrchestrationV2ProviderTurn,
      "providerThreadId" | "ordinal" | "status" | "contextBreakdown"
    >
  >,
  providerThread: Pick<OrchestrationV2ProviderThread, "id"> | null | undefined,
): ProviderTurnContextBreakdown | null {
  if (providerThread == null) return null;
  let latest: (typeof turns)[number] | null = null;
  for (const turn of turns) {
    if (turn.providerThreadId !== providerThread.id || turn.contextBreakdown === undefined)
      continue;
    if (turn.status === "pending" || turn.status === "running") continue;
    if (latest === null || turn.ordinal > latest.ordinal) latest = turn;
  }
  return latest?.contextBreakdown ?? null;
}

export function deriveLatestContextWindowSnapshot(
  entries: ReadonlyArray<{
    readonly item: ThreadStructureTurnItem;
  }>,
  liveUsage?: OrchestrationV2ProviderTurnTokenUsage | null,
  providerThread?: Pick<OrchestrationV2ProviderThread, "id" | "contextUsage" | "updatedAt"> | null,
): ContextWindowSnapshot | null {
  if (liveUsage != null) {
    const usedTokens = Math.max(0, liveUsage.usedTokens);
    const maxTokens = liveUsage.maxTokens ?? null;
    const usedPercentage =
      maxTokens !== null && maxTokens > 0 ? Math.min(100, (usedTokens / maxTokens) * 100) : null;
    const remainingTokens =
      maxTokens !== null ? Math.max(0, Math.round(maxTokens - usedTokens)) : null;
    const remainingPercentage = usedPercentage !== null ? Math.max(0, 100 - usedPercentage) : null;
    return {
      usedTokens,
      totalProcessedTokens: null,
      maxTokens,
      remainingTokens,
      usedPercentage,
      remainingPercentage,
      inputTokens: liveUsage.inputTokens ?? null,
      cachedInputTokens: liveUsage.cachedInputTokens ?? null,
      outputTokens: liveUsage.outputTokens ?? null,
      reasoningOutputTokens: liveUsage.reasoningOutputTokens ?? null,
      lastUsedTokens: null,
      lastInputTokens: null,
      lastCachedInputTokens: null,
      lastOutputTokens: null,
      lastReasoningOutputTokens: null,
      toolUses: null,
      durationMs: null,
      compactsAutomatically: true,
      autoCompactThreshold: liveUsage.autoCompactThreshold ?? null,
      ...(liveUsage.claudeCompactionConfig === undefined
        ? {}
        : { claudeCompactionConfig: liveUsage.claudeCompactionConfig }),
      ...(liveUsage.codexCompactionConfig === undefined
        ? {}
        : { codexCompactionConfig: liveUsage.codexCompactionConfig }),
      cost: null,
      updatedAt: liveUsage.updatedAt,
    };
  }
  const providerUsage = providerThread?.contextUsage;
  const providerUsageUpdatedAt = providerThread?.updatedAt;
  if (
    providerUsage !== null &&
    providerUsage !== undefined &&
    providerUsageUpdatedAt !== undefined
  ) {
    const maxTokens = asFiniteNumber(providerUsage.maxTokens);
    const usedTokens = providerUsage.usedTokens;
    const usedPercentage =
      maxTokens !== null && maxTokens > 0 ? Math.min(100, (usedTokens / maxTokens) * 100) : null;
    return {
      usedTokens,
      totalProcessedTokens: asFiniteNumber(providerUsage.totalProcessedTokens),
      maxTokens,
      remainingTokens: maxTokens === null ? null : Math.max(0, Math.round(maxTokens - usedTokens)),
      usedPercentage,
      remainingPercentage: usedPercentage === null ? null : Math.max(0, 100 - usedPercentage),
      inputTokens: asFiniteNumber(providerUsage.inputTokens),
      cachedInputTokens: asFiniteNumber(providerUsage.cachedInputTokens),
      outputTokens: asFiniteNumber(providerUsage.outputTokens),
      reasoningOutputTokens: asFiniteNumber(providerUsage.reasoningOutputTokens),
      lastUsedTokens: asFiniteNumber(providerUsage.lastUsedTokens),
      lastInputTokens: asFiniteNumber(providerUsage.lastInputTokens),
      lastCachedInputTokens: asFiniteNumber(providerUsage.lastCachedInputTokens),
      lastOutputTokens: asFiniteNumber(providerUsage.lastOutputTokens),
      lastReasoningOutputTokens: asFiniteNumber(providerUsage.lastReasoningOutputTokens),
      toolUses: asFiniteNumber(providerUsage.toolUses),
      durationMs: asFiniteNumber(providerUsage.durationMs),
      compactsAutomatically: providerUsage.compactsAutomatically ?? null,
      cost: providerUsage.cost ?? null,
      autoCompactThreshold: providerUsage.autoCompactThreshold ?? null,
      updatedAt: DateTime.formatIso(providerUsageUpdatedAt),
    };
  }
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (!entry || entry.item.type !== "compaction") {
      continue;
    }
    const payload = entry.item;
    // A retired provider thread's compaction says nothing about the active conversation.
    if (
      providerThread != null &&
      payload.providerThreadId != null &&
      payload.providerThreadId !== providerThread.id
    ) {
      continue;
    }
    const usedTokens = asFiniteNumber(payload.afterTokenCount);
    if (usedTokens === null || usedTokens < 0) {
      continue;
    }

    const maxTokens = null;
    const usedPercentage =
      maxTokens !== null && maxTokens > 0 ? Math.min(100, (usedTokens / maxTokens) * 100) : null;
    const remainingTokens =
      maxTokens !== null ? Math.max(0, Math.round(maxTokens - usedTokens)) : null;
    const remainingPercentage = usedPercentage !== null ? Math.max(0, 100 - usedPercentage) : null;

    return {
      usedTokens,
      totalProcessedTokens: asFiniteNumber(payload.beforeTokenCount),
      maxTokens,
      remainingTokens,
      usedPercentage,
      remainingPercentage,
      inputTokens: null,
      cachedInputTokens: null,
      outputTokens: null,
      reasoningOutputTokens: null,
      lastUsedTokens: null,
      lastInputTokens: null,
      lastCachedInputTokens: null,
      lastOutputTokens: null,
      lastReasoningOutputTokens: null,
      toolUses: null,
      durationMs: null,
      compactsAutomatically: true,
      autoCompactThreshold: null,
      cost: null,
      updatedAt: DateTime.formatIso(payload.startedAt ?? payload.updatedAt),
    };
  }

  return null;
}

type BreakdownInput = Pick<
  ContextWindowSnapshot,
  | "usedTokens"
  | "maxTokens"
  | "autoCompactThreshold"
  | "inputTokens"
  | "cachedInputTokens"
  | "outputTokens"
  | "reasoningOutputTokens"
>;

export interface ContextBreakdownRow {
  readonly label: string;
  readonly tokens: number;
  readonly percent: number | null;
}

const percentOf = (tokens: number, max: number) => Math.round((tokens / max) * 1000) / 10;

/**
 * How the context window divides between what is used, what is free, and the reserve the
 * provider keeps before compacting. Providers report totals, not a per-category breakdown.
 */
export function contextBreakdown(usage: BreakdownInput) {
  const max = usage.maxTokens != null && usage.maxTokens > 0 ? usage.maxTokens : null;
  const used = Math.max(0, usage.usedTokens);
  const threshold =
    max !== null && usage.autoCompactThreshold != null && usage.autoCompactThreshold < max
      ? usage.autoCompactThreshold
      : null;
  const rows: ContextBreakdownRow[] = [
    {
      label: "Used",
      tokens: used,
      percent: max === null ? null : percentOf(Math.min(used, max), max),
    },
  ];
  if (max !== null) {
    const reserve = threshold === null ? 0 : Math.max(0, Math.min(max - threshold, max - used));
    const free = Math.max(0, max - used - reserve);
    rows.push({ label: "Free", tokens: free, percent: percentOf(free, max) });
    if (threshold !== null) {
      rows.push({
        label: "Auto-compact reserve",
        tokens: reserve,
        percent: percentOf(reserve, max),
      });
    }
  }
  const kinds = (
    [
      ["Input", usage.inputTokens],
      ["Cached input", usage.cachedInputTokens],
      ["Output", usage.outputTokens],
      ["Reasoning", usage.reasoningOutputTokens],
    ] as const
  ).flatMap(([label, tokens]) => (tokens == null ? [] : [{ label, tokens }]));
  // Warn on the way to auto-compaction; without a threshold, fall back to how full the window is.
  const limit = threshold ?? max;
  const tone: "normal" | "warning" | "critical" =
    limit === null
      ? "normal"
      : used >= (threshold ?? limit * 0.9)
        ? "critical"
        : used >= (threshold === null ? limit * 0.8 : threshold * 0.9)
          ? "warning"
          : "normal";
  return {
    tone,
    usedTokens: used,
    maxTokens: max,
    usedPercent: max === null ? null : percentOf(Math.min(used, max), max),
    rows,
    kinds,
    compactsAtPercent: threshold === null || max === null ? null : percentOf(threshold, max),
  };
}

export interface ContextTurnUsageInput {
  readonly ordinal: number;
  readonly usedTokens: number;
  readonly inputTokens?: number | null;
  readonly cachedInputTokens?: number | null;
}

export interface ContextTurnHistoryRow {
  readonly ordinal: number;
  readonly usedTokens: number;
  readonly deltaTokens: number | null;
  /** Set when `deltaTokens` spans a gap of omitted turns without usage. */
  readonly previousOrdinal: number | null;
  readonly inputTokens: number | null;
  readonly cachedInputTokens: number | null;
  readonly cacheHitPercent: number | null;
}

/**
 * Per-turn context size, change from the previous turn (or `startingTokens` on the first turn),
 * and prompt cache hit rate. Returned newest first so the latest turn is visible without scrolling.
 */
export function contextTurnHistory(
  turns: ReadonlyArray<ContextTurnUsageInput>,
  startingTokens: number | null = null,
): ReadonlyArray<ContextTurnHistoryRow> {
  const sorted = [...turns].sort((a, b) => a.ordinal - b.ordinal);
  const rows: ContextTurnHistoryRow[] = [];
  let previousUsed: number | null = null;
  let lastOrdinal: number | null = null;
  for (let index = 0; index < sorted.length; index += 1) {
    const turn = sorted[index]!;
    const usedTokens = Math.max(0, turn.usedTokens);
    const inputTokens = turn.inputTokens ?? null;
    const cachedInputTokens = turn.cachedInputTokens ?? null;
    const deltaTokens =
      index === 0
        ? startingTokens !== null
          ? usedTokens - startingTokens
          : null
        : previousUsed !== null
          ? usedTokens - previousUsed
          : null;
    const previousOrdinal =
      lastOrdinal !== null && turn.ordinal > lastOrdinal + 1 ? lastOrdinal : null;
    const cacheHitPercent =
      inputTokens !== null && inputTokens > 0 && cachedInputTokens !== null
        ? Math.min(100, Math.max(0, Math.round((cachedInputTokens / inputTokens) * 100)))
        : null;
    rows.push({
      ordinal: turn.ordinal,
      usedTokens,
      deltaTokens,
      previousOrdinal,
      inputTokens,
      cachedInputTokens,
      cacheHitPercent,
    });
    previousUsed = usedTokens;
    lastOrdinal = turn.ordinal;
  }
  return rows.reverse();
}

export function formatContextTurnDelta(deltaTokens: number | null): string {
  if (deltaTokens === null) return "-";
  if (deltaTokens === 0) return "0";
  return deltaTokens > 0
    ? `+${formatContextWindowTokens(deltaTokens)}`
    : `-${formatContextWindowTokens(Math.abs(deltaTokens))}`;
}

export function formatContextTurnSummary(row: ContextTurnHistoryRow): string {
  const signedDelta =
    row.deltaTokens === null
      ? null
      : row.deltaTokens > 0
        ? `+${formatCount(row.deltaTokens)}`
        : row.deltaTokens < 0
          ? `-${formatCount(Math.abs(row.deltaTokens))}`
          : "0";
  const delta =
    signedDelta === null
      ? ""
      : row.previousOrdinal !== null
        ? ` (${signedDelta} since turn #${row.previousOrdinal})`
        : ` (${signedDelta})`;
  const cache =
    row.cacheHitPercent !== null && row.inputTokens !== null && row.cachedInputTokens !== null
      ? `, ${formatCount(row.cachedInputTokens)} of ${formatCount(row.inputTokens)} input cached (${row.cacheHitPercent}%)`
      : "";
  return `Turn ${row.ordinal}: ${formatCount(row.usedTokens)} context${delta}${cache}`;
}

const SETTLED_RUN_STATUSES: ReadonlySet<string> = new Set([
  "completed",
  "interrupted",
  "failed",
  "cancelled",
]);

export interface DefaultContextRefreshState {
  readonly signal: string;
  readonly providerThreadId: string;
  readonly settledMarker: string;
  readonly activeRunId: string | null;
}

export const INITIAL_DEFAULT_CONTEXT_REFRESH_STATE: DefaultContextRefreshState = {
  signal: "",
  providerThreadId: "",
  settledMarker: "",
  activeRunId: null,
};

/**
 * Advances the default-context refresh state from a thread shell snapshot. Changes `signal` on
 * provider-thread switch, settled `latestRun`, or when a previously active run leaves execution
 * (such as settling while another run is already queued behind it), while holding steady across
 * run start, queuing, and streaming updates.
 */
export function nextDefaultContextRefreshState(
  shell:
    | (Pick<EnvironmentThreadShell, "activeProviderThreadId" | "latestRun"> & {
        readonly runtime?: Pick<
          NonNullable<EnvironmentThreadShell["runtime"]>,
          "activeRunId"
        > | null;
      })
    | null
    | undefined,
  previous: DefaultContextRefreshState = INITIAL_DEFAULT_CONTEXT_REFRESH_STATE,
): DefaultContextRefreshState {
  if (shell == null) return INITIAL_DEFAULT_CONTEXT_REFRESH_STATE;
  const providerThreadId = shell.activeProviderThreadId ?? "";
  const sameProvider = providerThreadId === previous.providerThreadId;
  const run = shell.latestRun;
  const settledRun =
    run !== null && (run.completedAt !== null || SETTLED_RUN_STATUSES.has(run.status))
      ? `${run.runId}:${run.status}:${run.completedAt ?? ""}`
      : null;
  const currentActiveRunId =
    shell.runtime !== undefined
      ? (shell.runtime?.activeRunId ?? null)
      : run !== null && settledRun === null && run.status !== "queued"
        ? run.runId
        : null;
  const activeRunDeparted =
    sameProvider && previous.activeRunId !== null && currentActiveRunId !== previous.activeRunId;
  const settledMarker =
    settledRun !== null
      ? settledRun
      : activeRunDeparted
        ? `settled:${previous.activeRunId}`
        : sameProvider
          ? previous.settledMarker
          : "";
  return {
    signal: `${providerThreadId}|${settledMarker}`,
    providerThreadId,
    settledMarker,
    activeRunId: currentActiveRunId,
  };
}

const MEASURED_CONTEXT_SEGMENTS = [
  ["mcp", "MCP"],
  ["tools", "Tools"],
  ["instructions", "Instructions"],
  ["systemPrompt", "System prompt"],
  ["skills", "Skills"],
  ["agents", "Agents"],
  ["other", "Other"],
  ["conversation", "Conversation"],
] as const satisfies ReadonlyArray<
  readonly [keyof ProviderTurnContextBreakdown["categories"], string]
>;

export interface MeasuredContextSegment {
  readonly key: keyof ProviderTurnContextBreakdown["categories"];
  readonly label: string;
  readonly tokens: number;
}

/** The measured categories in a fixed order, so a legend reads the same turn to turn; empty ones drop out. */
export function measuredContextSegments(
  breakdown: Pick<ProviderTurnContextBreakdown, "categories">,
): ReadonlyArray<MeasuredContextSegment> {
  return MEASURED_CONTEXT_SEGMENTS.flatMap(([key, label]) => {
    const tokens = breakdown.categories[key];
    return tokens > 0 ? [{ key, label, tokens }] : [];
  });
}

/** One line for a session whose tool search Claude reports off, or null when on or unreported. */
export function toolSearchOffNotice(
  toolSearch: ProviderTurnContextBreakdown["toolSearch"],
): string | null {
  if (toolSearch === undefined || toolSearch.enabled) return null;
  const reason = toolSearch.reason?.trim();
  if (reason === "auto_below_threshold") {
    return "Claude reports tool search is off for this session because tool definitions are below the auto threshold, so every MCP tool's full definition loads at the start.";
  }
  if (reason === "auto_held") {
    return "Claude reports tool search is off for this session because it is held off for this conversation, so every MCP tool's full definition loads at the start.";
  }
  if (!reason || reason === "standard_mode") {
    return "Claude reports tool search is off for this session (cause not known), so every MCP tool's full definition loads at the start.";
  }
  return `Claude reports tool search is off for this session, so every MCP tool's full definition loads at the start. Claude reported: ${reason}`;
}
