import {
  isOrchestrationV2WorkActive,
  ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE,
  type MessageId,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2HeldByRestart,
  type OrchestrationV2ProviderFailure,
  type OrchestrationV2Run,
  type ProjectId,
  type OrchestrationV2Subagent,
  type RunId,
} from "@weave/contracts";

import { latestExecutedRun } from "@weave/shared/orchestrationV2ThreadError";

import { isActiveRun } from "./CommandPolicy.ts";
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

/** What a handoff saw before it asked the other machine; a Stop it sends needs all of it to hold. */
export interface ThreadStopExpectation {
  readonly projectId: ProjectId;
  readonly latestExecutedRunId: RunId | null;
}

/**
 * The run that executed last marks progress: a run that starts becomes it whatever its queue
 * ordinal, since an unfinished run ranks above every finished one.
 */
export function threadStopExpectation(records: {
  readonly thread: { readonly projectId: ProjectId };
  readonly runs: ReadonlyArray<OrchestrationV2Run>;
}): ThreadStopExpectation {
  return {
    projectId: records.thread.projectId,
    latestExecutedRunId: latestExecutedRun(records.runs)?.id ?? null,
  };
}

/** Same project, and no run started since the expectation was taken. */
export function threadUnchangedSince(
  records: Parameters<typeof threadStopExpectation>[0],
  expected: ThreadStopExpectation,
): boolean {
  return (
    records.thread.projectId === expected.projectId &&
    (latestExecutedRun(records.runs)?.id ?? null) === expected.latestExecutedRunId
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

/** Whether the message is the user's own, not an agent's, an automation's or a wake. */
const isOwnMessage = (
  message: Pick<OrchestrationV2ConversationMessage, "createdBy" | "scheduledTaskId">,
) => message.createdBy === "user" && message.scheduledTaskId === undefined;

/**
 * Whether the run's message is the user's own and never went out, because the workspace for it
 * could not be prepared. It waits for Retry. Matches runMessageNeverSent in SQL.
 */
export function runMessageNeverSent(input: {
  readonly run: Pick<OrchestrationV2Run, "userMessageId"> | null;
  readonly failure: Pick<OrchestrationV2ProviderFailure, "code"> | null;
  readonly messages: ReadonlyArray<
    Pick<OrchestrationV2ConversationMessage, "id" | "createdBy" | "scheduledTaskId">
  >;
}): boolean {
  return (
    input.failure?.code === ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE &&
    input.messages.some(
      (message) => message.id === input.run?.userMessageId && isOwnMessage(message),
    )
  );
}

/**
 * Why a restart holds the first queued message that waits for the user to send it. One from an agent
 * that was certainly not sent goes out by itself after the next turn, so it waits only while no turn
 * runs. An automation's prompt is left out.
 */
export function threadMessageHeldByRestart(records: {
  readonly runs: ReadonlyArray<OrchestrationV2Run>;
  readonly messages: ReadonlyArray<
    Pick<OrchestrationV2ConversationMessage, "id" | "createdBy" | "scheduledTaskId">
  >;
}): OrchestrationV2HeldByRestart | undefined {
  const working = records.runs.some(isActiveRun);
  const waitsForUser = (run: OrchestrationV2Run) => {
    const message = records.messages.find((candidate) => candidate.id === run.userMessageId);
    return (
      message !== undefined &&
      message.scheduledTaskId === undefined &&
      (message.createdBy === "user" || run.heldByRestart === "maybe-received" || !working)
    );
  };
  return records.runs
    .filter(
      (run) =>
        run.status === "queued" &&
        run.queueHeld === true &&
        run.heldByRestart !== undefined &&
        waitsForUser(run),
    )
    .toSorted((a, b) => (a.queuePosition ?? a.ordinal) - (b.queuePosition ?? b.ordinal))[0]
    ?.heldByRestart;
}
