import { goalStatusNeedsReason, type Group } from "@weave/contracts";

/** A thread that works on a goal, as its newest turn left it. */
export interface GoalMember {
  /** It helps another thread, rather than leading the goal. */
  readonly helper: boolean;
  /** It is not on the goal's own computer. */
  readonly elsewhere: boolean;
  readonly joinedAt: string;
  /** A turn of it runs, or waits in its queue. A turn that a Stop holds there does not. */
  readonly live: boolean;
  readonly endedAt: string | null;
  readonly status: string | undefined;
  /** When the user stopped the turn, if that came before it ended. */
  readonly stoppedAt: string | null;
}

/**
 * When the user stopped the goal's helpers, while nobody has gone on since; null otherwise. Every
 * view and the agents ask here. With a member elsewhere not every view could know, so none says it.
 */
export function goalStoppedAt(
  goal: Pick<Group, "status" | "reportedAt">,
  members: readonly GoalMember[],
): string | null {
  if (goal.status === "done" || goal.status === "dropped" || goalStatusNeedsReason(goal.status))
    return null;
  const helpers = members.filter(({ helper }) => helper);
  if (members.some(({ elsewhere }) => elsewhere) || helpers.some(({ live }) => live)) return null;
  const time = (at: string | null | undefined) => (at ? Date.parse(at) : 0);
  const stoppedAt = helpers
    .filter(
      ({ status, stoppedAt, joinedAt }) =>
        (status === "interrupted" || status === "cancelled") && time(stoppedAt) > time(joinedAt),
    )
    .reduce<string | null>((a, b) => (time(a) >= time(b.stoppedAt) ? a : b.stoppedAt), null);
  // A helper that just finished as the stop came did not go on.
  const wentOn = helpers.some((other) => !other.stoppedAt && time(other.endedAt) > time(stoppedAt));
  return wentOn || time(goal.reportedAt) > time(stoppedAt) ? null : stoppedAt;
}

/**
 * When the user stopped the arc's lead, while nobody in the arc has gone on since; null otherwise.
 * A stop on the lead's thread that cut only its helpers counts as one of the lead.
 * Nobody records which goal a lead works on, so its stop shows on the arc and on none of its goals.
 */
export function arcStoppedAt(
  arc: Parameters<typeof goalStoppedAt>[0],
  lead: GoalMember,
  others: readonly GoalMember[],
): string | null {
  const everyone = [lead, ...others].map((member) => ({ ...member, helper: true }));
  // On its own first: a stop of the helpers alone is not one of the arc.
  return goalStoppedAt(arc, everyone.slice(0, 1)) !== null && goalStoppedAt(arc, everyone) !== null
    ? lead.stoppedAt
    : null;
}
