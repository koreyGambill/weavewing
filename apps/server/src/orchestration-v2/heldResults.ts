import type { NodeId, OrchestrationV2Subagent } from "@weave/contracts";
import { subagentEndedWithoutResult } from "@weave/provider-core/server/subagentProjection";

import { taskLabel } from "./delegatedTaskStall.ts";

export function isTerminalDelegatedTaskStatus(status: OrchestrationV2Subagent["status"]): boolean {
  return (
    status === "completed" ||
    status === "failed" ||
    status === "cancelled" ||
    status === "interrupted"
  );
}

/** A grouped task's result waits for every app-owned task of its parent run and group to end. */
export function completionGroupHeld(
  task: Pick<OrchestrationV2Subagent, "id" | "runId" | "completionGroup">,
  tasks: ReadonlyArray<
    Pick<OrchestrationV2Subagent, "id" | "origin" | "runId" | "completionGroup" | "status">
  >,
): boolean {
  return (
    task.completionGroup !== undefined &&
    tasks.some(
      (other) =>
        other.id !== task.id &&
        other.origin === "app_owned" &&
        other.runId === task.runId &&
        other.completionGroup === task.completionGroup &&
        !isTerminalDelegatedTaskStatus(other.status),
    )
  );
}

/**
 * Ended tasks whose results the lead has not seen because their group still works. One that ended
 * before a sibling joined is `claimed`: its wake is reserved, and waits for the group unless sent.
 */
export const heldResults = (
  tasks: ReadonlyArray<OrchestrationV2Subagent>,
  told: ReadonlySet<NodeId>,
) =>
  tasks.filter(
    (task) =>
      task.origin === "app_owned" &&
      isTerminalDelegatedTaskStatus(task.status) &&
      (task.completionDelivery?.state === "pending" ||
        task.completionDelivery?.state === "claimed") &&
      !told.has(task.id) &&
      completionGroupHeld(task, tasks),
  );

/** Names held results to the lead, which would otherwise call them pending. Empty for none. */
export const heldResultsContext = (
  held: ReadonlyArray<
    Pick<OrchestrationV2Subagent, "id" | "title" | "prompt" | "status" | "result">
  >,
): string =>
  held.length === 0
    ? ""
    : [
        "These helpers have ended, but their results wait because other helpers of their group still work:",
        ...held.map(
          (task) =>
            `-${taskLabel(task)} ${subagentEndedWithoutResult(task.status, task.result) ? "ended without a result" : task.status} (taskId ${task.id})`,
        ),
        "Read each with task_status before you say what is done, pending or passed: a completed review can still ask for changes. The group's report leaves out what you have read. Let the helpers that still work go on.",
      ].join("\n");
