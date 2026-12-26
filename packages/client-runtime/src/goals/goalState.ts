import type { Group } from "@weave/contracts";

export interface GoalState {
  readonly status: string | null;
  readonly keepChecking?: Group["keepChecking"];
}

/** Whether a goal's recorded status ends it. */
export function goalFinished(status: string | null) {
  return status === "done" || status === "dropped";
}

/** Marked done, but its daily check found that it no longer holds. */
export const goalBroken = ({ status, keepChecking }: GoalState) =>
  status === "done" && keepChecking?.state === "wrong";

/**
 * Whether the goal is over for the user. One that no longer holds is not, though its recorded status
 * stays done. Lists and counts ask this.
 */
export const goalSettled = (goal: GoalState) => goalFinished(goal.status) && !goalBroken(goal);
