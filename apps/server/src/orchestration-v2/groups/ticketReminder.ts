import type { Group, GroupId, GroupTrackerLink } from "@weave/contracts";

/** Other programs link their own records, whose keys mean nothing to Bitwing. */
export const isBitwingTicket = ({ tracker, target }: GroupTrackerLink) =>
  target === "ticket" && tracker.toLowerCase() === "bitwing";

/** The Bitwing tickets of a finished goal that no other goal still works on. */
export function ticketsToSettle(
  groups: ReadonlyArray<Group>,
  goalId: GroupId,
): ReadonlyArray<string> {
  const byId = new Map(groups.map((group) => [group.id, group]));
  const keysOf = (group: Group) => group.trackerLinks.filter(isBitwingTicket).map(({ key }) => key);
  const isOpen = (goal: Group) => {
    if (goal.status === "done" || goal.status === "dropped") return false;
    let above: Group | undefined = goal;
    while (above?.kind === "goal")
      above = above.parentId === null ? undefined : byId.get(above.parentId);
    // Nobody works on what a finished arc left open.
    return above?.status !== "done";
  };
  const goal = byId.get(goalId);
  if (goal?.kind !== "goal" || goal.status !== "done") return [];
  const held = new Set(
    groups.filter((group) => group.kind === "goal" && isOpen(group)).flatMap(keysOf),
  );
  return [...new Set(keysOf(goal))].filter((key) => !held.has(key));
}

export function renderTicketReminder(
  open: ReadonlyArray<string>,
  unreadable: ReadonlyArray<string>,
): string {
  return [
    open.length > 0 &&
      `Linked tickets still open: ${open.join(", ")}. Should they be closed? Compare each with what was delivered. Close it if that is clear and your instructions allow it; otherwise ask the user.`,
    unreadable.length > 0 &&
      `Could not read the status of linked tickets: ${unreadable.join(", ")}. Check them, or tell the user their status is unknown.`,
  ]
    .filter((line) => line !== false)
    .join("\n");
}
