import {
  isOrchestrationV2WorkActive,
  type ProjectId,
  type OrchestrationV2Subagent,
  type RunId,
} from "@t3tools/contracts";

/** Unfinished runs (including queued) or open requests block moving a thread to another project. */
export function threadHasUnfinishedWork(records: {
  readonly runs: ReadonlyArray<{ readonly status: string }>;
  readonly runtimeRequests: ReadonlyArray<{ readonly status: string }>;
}): boolean {
  return (
    records.runs.some(
      (run) =>
        run.status !== "completed" &&
        run.status !== "failed" &&
        run.status !== "cancelled" &&
        run.status !== "interrupted" &&
        run.status !== "rolled_back",
    ) || records.runtimeRequests.some((request) => request.status === "pending")
  );
}

/**
 * Work a handoff to another machine refuses, or stops first: unfinished runs and requests,
 * active subagents, and background tasks on any of the thread's provider threads.
 */
export function threadWorkInFlight(
  records: Parameters<typeof threadHasUnfinishedWork>[0] & {
    readonly subagents: ReadonlyArray<{ readonly status: OrchestrationV2Subagent["status"] }>;
    readonly providerThreads: ReadonlyArray<{
      readonly pendingBackgroundTasks?: ReadonlyArray<unknown> | undefined;
    }>;
  },
): boolean {
  return (
    threadHasUnfinishedWork(records) ||
    records.subagents.some((task) => isOrchestrationV2WorkActive(task.status)) ||
    records.providerThreads.some(({ pendingBackgroundTasks }) => !!pendingBackgroundTasks?.length)
  );
}

type StartedRuns = ReadonlyArray<{
  readonly id: RunId;
  readonly status: string;
  readonly ordinal: number;
}>;

/** The latest run that started, or null; a queued run has not started. */
export function latestStartedRunId(runs: StartedRuns): RunId | null {
  let latest: StartedRuns[number] | undefined;
  for (const run of runs) {
    if (run.status !== "queued" && (latest === undefined || run.ordinal > latest.ordinal)) {
      latest = run;
    }
  }
  return latest?.id ?? null;
}

/** What a handoff saw before it asked the other machine; a Stop it sends needs all of it to hold. */
export interface ThreadStopExpectation {
  readonly projectId: ProjectId;
  readonly latestRunId: RunId | null;
}

export function threadStopExpectation(records: {
  readonly thread: { readonly projectId: ProjectId };
  readonly runs: StartedRuns;
}): ThreadStopExpectation {
  return { projectId: records.thread.projectId, latestRunId: latestStartedRunId(records.runs) };
}

/** Same project, nothing queued, and no run started since the expectation was taken. */
export function threadUnchangedSince(
  records: Parameters<typeof threadStopExpectation>[0],
  expected: ThreadStopExpectation,
): boolean {
  return (
    records.thread.projectId === expected.projectId &&
    !records.runs.some((run) => run.status === "queued") &&
    latestStartedRunId(records.runs) === expected.latestRunId
  );
}
