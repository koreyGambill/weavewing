import type { OrchestrationV2Subagent } from "@weave/contracts";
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

const startFailed = (task: Pick<OrchestrationV2Subagent, "completionDelivery">) =>
  task.completionDelivery?.startFailed === true;

/** A report that still gets a wake. One that lost its wake does not: the lead's next turn names it. */
export const awaitsWake = (task: Pick<OrchestrationV2Subagent, "completionDelivery">): boolean =>
  task.completionDelivery?.state === "pending" && !startFailed(task);

/** What a lead was told of: a result can first wait for its group and later lose its wake. */
export const heldResultKey = (
  task: Pick<OrchestrationV2Subagent, "id" | "completionDelivery">,
): string => `${task.id}:${startFailed(task) ? "start-failed" : "group"}`;

/**
 * Ended tasks whose results the lead has not seen because their group still works, or because the
 * turn that was to bring them failed or was stopped before its agent did anything. One that ended before a sibling joined is `claimed`: its
 * wake is reserved, and waits for the group unless sent.
 */
export const heldResults = (
  tasks: ReadonlyArray<OrchestrationV2Subagent>,
  told: ReadonlySet<string>,
) =>
  tasks.filter(
    (task) =>
      task.origin === "app_owned" &&
      isTerminalDelegatedTaskStatus(task.status) &&
      (task.completionDelivery?.state === "pending" ||
        task.completionDelivery?.state === "claimed") &&
      !told.has(heldResultKey(task)) &&
      (startFailed(task) || completionGroupHeld(task, tasks)),
  );

type HeldTask = Pick<
  OrchestrationV2Subagent,
  "id" | "title" | "prompt" | "status" | "result" | "completionDelivery" | "sharesReportOf"
>;

/** One line per report: tasks that share one are named together, with one of them to read. */
const heldLines = (tasks: ReadonlyArray<HeldTask>) =>
  [...Map.groupBy(tasks, (task) => task.sharesReportOf ?? task.id).values()].map((sharing) => {
    const [task, ...others] = sharing as [HeldTask, ...HeldTask[]];
    const ids =
      others.length === 0
        ? `taskId ${task.id}`
        : `taskId ${task.id}; the same report also answers ${others.map(({ id }) => id).join(", ")}, so read only this one`;
    return `-${taskLabel(task)} ${subagentEndedWithoutResult(task.status, task.result) ? "ended without a result" : task.status} (${ids})`;
  });

/** Names held results to the lead, which would otherwise call them pending. Empty for none. */
export const heldResultsContext = (held: ReadonlyArray<HeldTask>): string => {
  const undelivered = held.filter(startFailed);
  const grouped = held.filter((task) => !startFailed(task));
  return [
    ...(undelivered.length === 0
      ? []
      : [
          "These helpers have ended, but their reports may not have reached you, because the turn that was to bring them failed or was stopped. Do not wait for them:",
          ...heldLines(undelivered),
          "Read each with task_status before you say what is done, pending or passed.",
        ]),
    ...(grouped.length === 0
      ? []
      : [
          "These helpers have ended, but their results wait because other helpers of their group still work:",
          ...heldLines(grouped),
          "Read each with task_status before you say what is done, pending or passed: a completed review can still ask for changes. The group's report leaves out what you have read. Let the helpers that still work go on.",
        ]),
  ].join("\n");
};
