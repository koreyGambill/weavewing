import type { CommandId, Group, GroupCommand } from "@weave/contracts";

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

/**
 * Command ids for one form. The same commands sent again after a failure keep their id, so that the
 * server counts them once even if the first ones arrived and only the reply was lost.
 */
export function repeatableCommandIds(fresh: () => CommandId) {
  let failed: { readonly key: string; readonly id: CommandId } | null = null;
  return {
    idFor(commands: readonly GroupCommand[]) {
      const key = JSON.stringify(commands);
      failed = failed?.key === key ? failed : { key, id: fresh() };
      return failed.id;
    },
    succeeded() {
      failed = null;
    },
  };
}
