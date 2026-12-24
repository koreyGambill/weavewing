import type {
  GoalCheck,
  GoalEvidenceReport,
  GoalLane,
  GoalLaneState,
  Group,
  OrchestrationV2DelegateRole,
  RunId,
  ThreadId,
} from "@weave/contracts";
import { numberedFindings, standingResults, succeeded, type PhaseResult } from "./phaseTimeline.ts";

type Kind = GoalEvidenceReport["kind"];

/** The newest turn of a thread that is linked to the goal. */
export interface LaneRun {
  readonly id: RunId;
  readonly threadId: ThreadId;
  readonly role: OrchestrationV2DelegateRole | null;
  readonly endedAt: string | null;
  /** The thread helps with another open goal too, so only a report says which one the turn is for. */
  readonly shared: boolean;
}

/** What is known to have happened. `delivered` is only for a delivery that worked in full. */
interface Step {
  readonly kind: Kind;
  readonly result: GoalEvidenceReport["result"];
  readonly at: string;
  readonly reported: boolean;
  readonly delivered: boolean;
}

/** The lane that work of a kind is done in. A delivery has none until it worked. */
const WORK_LANE: Partial<Record<Kind, GoalLane>> = {
  design: "design",
  research: "design",
  implementation: "build",
  review: "review",
  test: "review",
};
const DELIVERY_LANE: Partial<Record<Kind, GoalLane>> = {
  landing: "landed",
  release: "live",
  install: "live",
};
const ORDER: readonly GoalLane[] = ["design", "build", "review", "landed", "live", "done"];
const time = (at: string) => Date.parse(at);

function checkSteps(checks: readonly GoalCheck[]) {
  return checks.flatMap(({ kind, status, withdrawn, recordedAt: at }): Step[] =>
    !withdrawn &&
    (status === "passed" || status === "failed") &&
    (kind === "implementation" || kind === "review" || kind === "test" || kind === "landing")
      ? [
          {
            kind,
            result: status,
            at,
            reported: true,
            delivered: kind === "landing" && status === "passed",
          },
        ]
      : [],
  );
}

/**
 * Where a goal stands. Whoever works on it now says so first. When nobody does, it is as far as
 * its last delivery, unless something was built since. An open finding keeps it in review. Nothing is guessed from a goal
 * that no agent with a known job has worked on: it gets no lane.
 */
export function goalLane({
  status,
  checks,
  runs,
  results,
}: {
  readonly status: Group["status"];
  readonly checks: readonly GoalCheck[];
  readonly runs: readonly LaneRun[];
  readonly results: readonly PhaseResult[];
}): Pick<GoalLaneState, "lanes" | "last" | "unfixed" | "running"> {
  const standing = standingResults(results).results;
  // A late word on a completion says nothing about a goal that was opened again since.
  const current = standing.filter(({ outdated }) => !outdated);
  const reported = Map.groupBy(current, ({ runId }) => runId);
  // Such a turn did tell what came of it, only about work from before.
  const told = new Set(standing.map(({ runId }) => runId));
  const kindOf = (run: LaneRun) =>
    reported.get(run.id)?.findLast(({ report }) => WORK_LANE[report.kind])?.report.kind ?? run.role;
  const counted = runs.filter((run) => !run.shared || reported.has(run.id));
  const running = counted
    .filter(({ endedAt }) => endedAt === null)
    .map((run) => ({ threadId: run.threadId, kind: kindOf(run) }));

  const steps = [
    ...checkSteps(checks),
    ...current.map((result): Step => ({
      kind: result.report.kind,
      result: result.report.result,
      at: result.at,
      reported: true,
      delivered:
        DELIVERY_LANE[result.report.kind] !== undefined &&
        result.report.result !== "partial" &&
        succeeded(result),
    })),
    ...counted.flatMap(({ id, role, endedAt }): Step[] =>
      role === null || endedAt === null || told.has(id)
        ? []
        : [{ kind: role, result: undefined, at: endedAt, reported: false, delivered: false }],
    ),
  ]
    .filter(({ kind }) => kind !== "other")
    .sort((a, b) => time(a.at) - time(b.at));
  const last = steps.at(-1);

  const built = steps.findLast(
    ({ kind, result }) => kind === "implementation" && result !== "failed" && result !== "skipped",
  );
  const deliveries = steps.filter(
    ({ delivered, at }) => delivered && (!built || time(at) >= time(built.at)),
  );
  const unfixed = numberedFindings(results).filter(({ finding }) => finding.state === "not_fixed");

  const lanes = new Set<GoalLane>();
  if (status === "done") lanes.add("done");
  else {
    for (const { kind } of running) {
      const lane = kind && WORK_LANE[kind];
      if (lane) lanes.add(lane);
    }
    if (unfixed.length > 0) lanes.add("review");
    if (lanes.size === 0 && deliveries.length > 0)
      lanes.add(deliveries.some(({ kind }) => DELIVERY_LANE[kind] === "live") ? "live" : "landed");
    if (lanes.size === 0) {
      const lane = steps.map(({ kind }) => WORK_LANE[kind]).findLast((lane) => lane !== undefined);
      if (lane) lanes.add(lane);
    }
  }
  return {
    lanes: ORDER.filter((lane) => lanes.has(lane)),
    last: last
      ? {
          kind: last.kind,
          at: last.at,
          reported: last.reported,
          ...(last.result === undefined ? {} : { result: last.result }),
        }
      : null,
    unfixed: status === "done" ? 0 : unfixed.length,
    running,
  };
}
