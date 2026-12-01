import {
  RunId,
  type ThreadInsights,
  type ThreadInsightsGetInput,
  type ThreadLoadEvent,
  type ThreadUsagePoint,
} from "@t3tools/contracts";

export type InspectSection = "loads" | "tokens";

/** Which runs the sheet inspects. A run id stays tagged so it can never read as Latest or All. */
export type InspectRunSelection =
  | { readonly kind: "latest" }
  | { readonly kind: "all" }
  | { readonly kind: "run"; readonly runId: RunId };

export const LATEST_RUN: InspectRunSelection = { kind: "latest" };

/** The server lists loads for one run only, so Loads shows Latest while All is chosen. */
export function effectiveRunSelection(
  section: InspectSection,
  selection: InspectRunSelection,
): InspectRunSelection {
  return section === "loads" && selection.kind === "all" ? LATEST_RUN : selection;
}

export function insightsRequest(
  selection: InspectRunSelection,
): Omit<ThreadInsightsGetInput, "threadId"> {
  switch (selection.kind) {
    case "latest":
      return {};
    case "all":
      return { allRuns: true };
    case "run":
      return { runId: selection.runId };
  }
}

const RUN_MENU_PREFIX = "run:";

export function runMenuId(selection: InspectRunSelection) {
  return selection.kind === "run" ? `${RUN_MENU_PREFIX}${selection.runId}` : selection.kind;
}

/** The selection a run-menu action id names, or null for an id the menu never offered. */
export function parseRunMenuId(id: string): InspectRunSelection | null {
  if (id === "latest") return LATEST_RUN;
  if (id === "all") return { kind: "all" };
  if (id.startsWith(RUN_MENU_PREFIX) && id.length > RUN_MENU_PREFIX.length) {
    return { kind: "run", runId: RunId.make(id.slice(RUN_MENU_PREFIX.length)) };
  }
  return null;
}

/**
 * Whether an answer is for the runs that were asked for. A server that ignores `runId` or
 * `allRuns` answers for its latest run, which must not be shown as the chosen run or as All.
 */
export function answerMatchesSelection(
  answer: Pick<ThreadInsights, "selectedRunId">,
  selection: InspectRunSelection,
) {
  switch (selection.kind) {
    case "latest":
      return true;
    case "all":
      return answer.selectedRunId === null;
    case "run":
      return answer.selectedRunId === selection.runId;
  }
}

function runOrdinalLabel(runs: ThreadInsights["runs"], runId: string | null): string | null {
  const run = runId === null ? undefined : runs.find((entry) => entry.id === runId);
  return run ? `Run ${run.ordinal}` : null;
}

/** The run picker's label: Latest names the run it resolved to once the answer says. */
export function runSelectionLabel(
  selection: InspectRunSelection,
  answer: Pick<ThreadInsights, "runs" | "selectedRunId"> | null,
) {
  switch (selection.kind) {
    case "all":
      return "All runs";
    case "latest": {
      const resolved = answer ? runOrdinalLabel(answer.runs, answer.selectedRunId) : null;
      return resolved ? `Latest · ${resolved}` : "Latest run";
    }
    case "run":
      return (answer ? runOrdinalLabel(answer.runs, selection.runId) : null) ?? "Selected run";
  }
}

const SEPARATOR = /[\\/]/;

export interface LoadRow {
  readonly key: string;
  readonly title: string;
  /** The first path's directory, shown in full. */
  readonly parent: string | null;
  /** Names of any further paths. */
  readonly others: string | null;
  /** The server's label when it says more than the title. */
  readonly label: string | null;
  readonly kind: string;
  readonly evidence: "Reported" | "Inferred";
  readonly status: string;
  readonly failed: boolean;
  readonly toolName: string;
  readonly at: string;
  /** Output size and estimate, only where the server knows them. */
  readonly output: string | null;
}

const LOAD_KIND_LABELS: Record<ThreadLoadEvent["kind"], string> = {
  file: "File",
  skill: "Skill",
  instructions: "Instructions",
  search: "Search",
  resource: "Resource",
  knowledge: "Knowledge",
};

const baseName = (path: string) => path.split(SEPARATOR).filter(Boolean).at(-1);

export function loadRow(event: ThreadLoadEvent): LoadRow {
  const path = event.paths[0];
  const name = (path === undefined ? undefined : baseName(path)) ?? event.label;
  const parent = path?.replace(/[\\/][^\\/]+$/, "") || null;
  const title =
    event.kind === "skill" && name === "SKILL.md" && parent
      ? `${baseName(parent) ?? parent} / ${name}`
      : name;
  const others = event.paths
    .slice(1)
    .map((entry) => baseName(entry) ?? entry)
    .join(" · ");
  const output = [
    event.outputBytes === null ? null : `${formatCount(event.outputBytes)} bytes`,
    event.estimatedOutputTokens === null
      ? null
      : `~${formatCount(event.estimatedOutputTokens)} tokens`,
  ].filter(Boolean);
  return {
    key: event.itemId,
    title,
    parent: parent === path ? null : parent,
    others: others || null,
    label: event.label && event.label !== title && event.label !== path ? event.label : null,
    kind: LOAD_KIND_LABELS[event.kind],
    evidence: event.evidence === "reported" ? "Reported" : "Inferred",
    status: event.status,
    failed: event.status === "failed",
    toolName: event.toolName,
    at: event.at,
    output: output.length > 0 ? output.join(" · ") : null,
  };
}

export function formatCount(value: number) {
  return value.toLocaleString("en-US");
}

/** The usage the selection covers: one run's turns, or every turn for All. */
export function usageForAnswer(answer: Pick<ThreadInsights, "selectedRunId" | "usage">) {
  return answer.selectedRunId === null
    ? answer.usage
    : answer.usage.filter((point) => point.runId === answer.selectedRunId);
}

export interface UsageTotals {
  /** Null when no counted turn reported input. */
  readonly input: number | null;
  readonly output: number | null;
  readonly measuredTurns: number;
  /** Every counted turn reported complete input and output. */
  readonly complete: boolean;
}

/** Provider-reported main-agent totals; local commands are excluded and missing counts stay unknown. */
export function usageTotals(points: ReadonlyArray<ThreadUsagePoint>): UsageTotals {
  const counted = points.filter((point) => !point.localCommand);
  const sum = (pick: (point: ThreadUsagePoint) => number | null) =>
    counted.some((point) => pick(point) !== null)
      ? counted.reduce((total, point) => total + (pick(point) ?? 0), 0)
      : null;
  return {
    input: sum((point) => point.inputTokens),
    output: sum((point) => point.outputTokens),
    measuredTurns: counted.filter(
      (point) => point.inputTokens !== null || point.outputTokens !== null,
    ).length,
    complete:
      counted.length > 0 &&
      counted.every(
        (point) =>
          point.status === "complete" && point.inputTokens !== null && point.outputTokens !== null,
      ),
  };
}

export interface UsageRow {
  readonly key: string;
  readonly ordinal: number;
  readonly at: string;
  /** "12,000 in · 300 out", or why the turn has no counts. */
  readonly summary: string;
  /** Cache, reasoning and other usage the turn reported. */
  readonly details: string | null;
  readonly notes: string | null;
  /** Bar widths as fractions of the largest counted turn; null hides a bar. */
  readonly inputBar: { readonly total: number; readonly subset: number } | null;
  readonly outputBar: { readonly total: number; readonly subset: number } | null;
}

const countOrUnknown = (value: number | null) => (value === null ? "unknown" : formatCount(value));

function bar(total: number | null, subset: number | null, max: number) {
  if (total === null) return null;
  return {
    total: Math.max(0, total) / max,
    subset: Math.max(0, Math.min(total, subset ?? 0)) / max,
  };
}

export function usageRows(points: ReadonlyArray<ThreadUsagePoint>): UsageRow[] {
  const max = Math.max(
    1,
    ...points
      .filter((point) => !point.localCommand)
      .flatMap((point) => [point.inputTokens ?? 0, point.outputTokens ?? 0]),
  );
  return points.map((point) => {
    const unreported = point.inputTokens === null && point.outputTokens === null;
    const summary = point.localCommand
      ? "Local command, excluded"
      : unreported
        ? "Usage unavailable"
        : `${countOrUnknown(point.inputTokens)} in · ${countOrUnknown(point.outputTokens)} out`;
    const details = (
      [
        ["Cache read", point.cachedInputTokens],
        ["Cache write", point.cacheCreationTokens],
        ["Reasoning", point.reasoningTokens],
        ["Other input", point.otherInputTokens],
        ["Other output", point.otherOutputTokens],
      ] as const
    )
      .filter(([, value]) => value !== null)
      .map(([label, value]) => `${label} ${formatCount(value ?? 0)}`)
      .join(" · ");
    const notes = [
      point.status === "partial" && !point.localCommand ? "Partial usage" : null,
      point.hasSubagents ? "Subagent activity reported" : null,
    ]
      .filter(Boolean)
      .join(" · ");
    const counted = !point.localCommand;
    return {
      key: point.turnId,
      ordinal: point.ordinal,
      at: point.at,
      summary,
      details: details || null,
      notes: notes || null,
      inputBar: counted ? bar(point.inputTokens, point.cachedInputTokens, max) : null,
      outputBar: counted ? bar(point.outputTokens, point.reasoningTokens, max) : null,
    };
  });
}
