import {
  isOrchestrationV2WorkActive,
  type MessageId,
  type ProjectId,
  type OrchestrationV2Subagent,
  type RunId,
} from "@t3tools/contracts";

import { stopHoldsQueuedMessage } from "./NotificationMailbox.ts";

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

/** Same project, and no run started since the expectation was taken. */
export function threadUnchangedSince(
  records: Parameters<typeof threadStopExpectation>[0],
  expected: ThreadStopExpectation,
): boolean {
  return (
    records.thread.projectId === expected.projectId &&
    latestStartedRunId(records.runs) === expected.latestRunId
  );
}

/**
 * A queued run Stop would hold, such as a user's follow-up, which a handoff refuses. A run
 * whose message is missing counts as held.
 */
export function threadHasHeldQueuedRun(records: {
  readonly runs: ReadonlyArray<{ readonly status: string; readonly userMessageId: MessageId }>;
  readonly messages: ReadonlyArray<
    { readonly id: MessageId } & Parameters<typeof stopHoldsQueuedMessage>[0]
  >;
}): boolean {
  return records.runs.some((run) => {
    if (run.status !== "queued") return false;
    const message = records.messages.find((candidate) => candidate.id === run.userMessageId);
    return message === undefined || stopHoldsQueuedMessage(message);
  });
}
