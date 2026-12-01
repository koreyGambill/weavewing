import type {
  OrchestrationV2RunStatus,
  ThreadTimeline,
  ThreadTimelineRelation,
} from "@t3tools/contracts";

/** Lanes past this keep the requested thread and the most recently active others. */
export const TIMELINE_LANE_LIMIT = 60;
/** Deeper lanes share this indent so a narrow phone keeps a usable track. */
export const TIMELINE_INDENT_LIMIT = 4;

export interface TimelineBar {
  readonly run: number;
  readonly status: OrchestrationV2RunStatus;
  readonly open: boolean;
  /** Percentages of the common time scale. */
  readonly left: number;
  readonly width: number;
}

export interface TimelineRunDetail {
  readonly run: number;
  readonly ordinal: number;
  readonly status: OrchestrationV2RunStatus;
  readonly model: string | null;
  readonly startedAt: number;
  readonly queuedMs: number;
  /** Null while the run is open. */
  readonly durationMs: number | null;
}

export interface TimelineLane {
  readonly lane: number;
  readonly threadId: string;
  readonly title: string;
  readonly relation: ThreadTimelineRelation;
  readonly indent: number;
  readonly bars: ReadonlyArray<TimelineBar>;
  /** Newest first. */
  readonly runs: ReadonlyArray<TimelineRunDetail>;
}

export interface TimelineLayout {
  readonly start: number;
  readonly end: number;
  readonly lanes: ReadonlyArray<TimelineLane>;
  readonly hiddenLanes: number;
  /** Runs past the server's cap plus any run naming a lane the answer does not carry. */
  readonly undrawnRuns: number;
}

export interface TimelineSummary {
  readonly wallMs: number;
  readonly agentMs: number;
  readonly runs: number;
  readonly models: ReadonlyArray<{ readonly model: string; readonly ms: number }>;
}

type Run = ThreadTimeline["runs"][number];

export const runEnd = (run: Run, now: number) =>
  run.durationMs === null ? Math.max(now, run.startedAt) : run.startedAt + run.durationMs;

export const timelineModel = (timeline: ThreadTimeline, run: { readonly model: number }) =>
  timeline.models[run.model] || null;

/** Keep every lane reachable even when the response has a bad parent link. */
function laneParents(timeline: ThreadTimeline, requestedLane: number) {
  const parents = timeline.lanes.map(({ parent }, lane) =>
    lane !== requestedLane && parent !== null && parent < timeline.lanes.length ? parent : null,
  );
  const visited = new Set<number>();
  for (const lane of parents.keys()) {
    const chain = new Set<number>();
    for (let at: number | null = lane; at !== null && !visited.has(at);) {
      if (chain.has(at)) {
        parents[at] = null;
        break;
      }
      chain.add(at);
      at = parents[at] ?? null;
    }
    for (const at of chain) visited.add(at);
  }
  return parents;
}

function ancestry(parents: ReadonlyArray<number | null>, lane: number): number[] {
  const chain: number[] = [];
  for (let at: number | null = lane; at !== null;) {
    chain.push(at);
    at = parents[at] ?? null;
  }
  return chain;
}

/** Depth-first from the roots; siblings by the earliest run in their subtree. */
function orderLanes(
  parents: ReadonlyArray<number | null>,
  runs: ReadonlyArray<Run>,
  requestedLane: number,
) {
  const firstStart = parents.map(() => Number.POSITIVE_INFINITY);
  for (const run of runs) {
    for (const lane of ancestry(parents, run.lane)) {
      firstStart[lane] = Math.min(firstStart[lane] ?? 0, run.startedAt);
    }
  }
  const children = new Map<number | null, number[]>();
  parents.forEach((parent, index) => {
    const siblings = children.get(parent);
    if (siblings) siblings.push(index);
    else children.set(parent, [index]);
  });
  const ordered: Array<{ lane: number; depth: number }> = [];
  const visited = new Set<number>();
  const visit = (parent: number | null, depth: number) => {
    const siblings = (children.get(parent) ?? []).toSorted(
      (a, b) =>
        Number(b === requestedLane) - Number(a === requestedLane) ||
        (firstStart[a] ?? 0) - (firstStart[b] ?? 0) ||
        a - b,
    );
    for (const lane of siblings) {
      if (visited.has(lane)) continue;
      visited.add(lane);
      ordered.push({ lane, depth });
      visit(lane, depth + 1);
    }
  };
  visit(null, 0);
  return ordered;
}

/** Every lane on one scale from the first request to the last end, or now while a run is open. */
export function layoutTimeline(
  timeline: ThreadTimeline,
  now: number,
  laneLimit = TIMELINE_LANE_LIMIT,
): TimelineLayout {
  const requestedLane = timeline.lanes.findIndex((lane) => lane.threadId === timeline.threadId);
  const parents = laneParents(timeline, requestedLane);
  const runs = timeline.runs.filter((run) => run.lane < timeline.lanes.length);
  let start = Number.POSITIVE_INFINITY;
  let end = Number.NEGATIVE_INFINITY;
  for (const run of runs) {
    start = Math.min(start, run.startedAt - run.queuedMs);
    end = Math.max(end, runEnd(run, now));
  }
  if (!Number.isFinite(start)) start = end = now;
  const span = Math.max(end - start, 1);
  const pct = (time: number) => ((time - start) / span) * 100;

  const bars = new Map<number, TimelineBar[]>();
  const details = new Map<number, TimelineRunDetail[]>();
  const lastActive = new Map<number, number>();
  timeline.runs.forEach((run, index) => {
    if (run.lane >= timeline.lanes.length) return;
    const finish = runEnd(run, now);
    const left = pct(run.startedAt);
    const bar: TimelineBar = {
      run: index,
      status: run.status,
      open: run.durationMs === null,
      left,
      width: pct(finish) - left,
    };
    const detail: TimelineRunDetail = {
      run: index,
      ordinal: run.ordinal,
      status: run.status,
      model: timelineModel(timeline, run),
      startedAt: run.startedAt,
      queuedMs: run.queuedMs,
      durationMs: run.durationMs,
    };
    const laneBars = bars.get(run.lane);
    if (laneBars) laneBars.push(bar);
    else bars.set(run.lane, [bar]);
    const laneDetails = details.get(run.lane);
    if (laneDetails) laneDetails.push(detail);
    else details.set(run.lane, [detail]);
    for (const lane of ancestry(parents, run.lane)) {
      lastActive.set(lane, Math.max(lastActive.get(lane) ?? 0, finish));
    }
  });

  const shown = orderLanes(parents, runs, requestedLane).filter(
    ({ lane }) => lastActive.has(lane) || parents[lane] === null,
  );
  const kept =
    shown.length <= laneLimit
      ? new Set(shown.map(({ lane }) => lane))
      : new Set(
          shown
            .toSorted(
              (a, b) =>
                Number(b.lane === requestedLane) - Number(a.lane === requestedLane) ||
                (lastActive.get(b.lane) ?? 0) - (lastActive.get(a.lane) ?? 0),
            )
            .slice(0, laneLimit)
            .map(({ lane }) => lane),
        );
  const lanes = shown.flatMap(({ lane: index, depth }): TimelineLane[] => {
    const lane = timeline.lanes[index];
    if (!lane || !kept.has(index)) return [];
    return [
      {
        lane: index,
        threadId: lane.threadId,
        title: lane.title.trim() || "Untitled thread",
        relation: lane.relation,
        indent: Math.min(depth, TIMELINE_INDENT_LIMIT),
        bars: bars.get(index) ?? [],
        runs: (details.get(index) ?? []).toSorted(
          (a, b) => b.startedAt - a.startedAt || b.ordinal - a.ordinal,
        ),
      },
    ];
  });
  return {
    start,
    end,
    lanes,
    hiddenLanes: shown.length - lanes.length,
    undrawnRuns:
      Math.max(timeline.totals.runs - timeline.runs.length, 0) +
      (timeline.runs.length - runs.length),
  };
}

/** Totals cover runs past the server's cap; open runs count up to `now`. */
export function summarizeTimeline(timeline: ThreadTimeline, now: number): TimelineSummary {
  const { totals } = timeline;
  const byModel = new Map(totals.finishedMsByModel.map(({ model, ms }) => [model, ms]));
  let agentMs = totals.finishedMs;
  let lastEnd = totals.lastCompletedAt ?? totals.firstStartedAt ?? now;
  for (const run of timeline.runs) {
    if (run.durationMs !== null) continue;
    const end = runEnd(run, now);
    const ms = end - run.startedAt;
    const model = timelineModel(timeline, run) ?? "";
    agentMs += ms;
    byModel.set(model, (byModel.get(model) ?? 0) + ms);
    lastEnd = Math.max(lastEnd, end);
  }
  return {
    wallMs: totals.firstStartedAt === null ? 0 : Math.max(lastEnd - totals.firstStartedAt, 0),
    agentMs,
    runs: totals.runs,
    models: [...byModel].map(([model, ms]) => ({ model, ms })).toSorted((a, b) => b.ms - a.ms),
  };
}

export const RUN_STATUS_LABELS: Record<OrchestrationV2RunStatus, string> = {
  preparing: "Preparing",
  queued: "Queued",
  starting: "Starting",
  running: "Running",
  waiting: "Waiting",
  completed: "Completed",
  interrupted: "Interrupted",
  failed: "Failed",
  cancelled: "Cancelled",
  rolled_back: "Rolled back",
};

export const RELATION_LABELS: Record<ThreadTimelineRelation, string> = {
  self: "This thread",
  delegate: "Delegate",
  subagent: "Subagent",
  "side-chat": "Side chat",
};
