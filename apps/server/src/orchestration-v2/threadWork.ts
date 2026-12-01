import { isOrchestrationV2WorkActive, type OrchestrationV2Subagent } from "@t3tools/contracts";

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
