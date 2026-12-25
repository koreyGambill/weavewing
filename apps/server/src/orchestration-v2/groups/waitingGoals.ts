import type { Group, GroupId } from "@weave/contracts";
import { quote } from "./goalCurationContext.ts";

const MAX_NAMED = 10;

/** What an agent that reopened a goal is told about the goals of its arc blocked on it. */
export function renderWaitingGoals(
  before: ReadonlyArray<Group>,
  after: ReadonlyArray<Group>,
  goalId: GroupId,
): string {
  const statusIn = (groups: ReadonlyArray<Group>) => groups.find(({ id }) => id === goalId)?.status;
  const previous = statusIn(before);
  // A retry finds the goal active already and has nothing to add.
  if (previous === undefined || previous === "active" || statusIn(after) !== "active") return "";
  const byId = new Map(after.map((group) => [group.id, group]));
  const arcOf = (id: GroupId): GroupId => {
    const group = byId.get(id);
    return group?.kind === "goal" && group.parentId !== null ? arcOf(group.parentId) : id;
  };
  const waiting = after.filter(
    (goal) =>
      goal.waitsForGoalId === goalId &&
      goal.status === "blocked" &&
      arcOf(goal.id) === arcOf(goalId),
  );
  if (waiting.length === 0) return "";
  const named = waiting.slice(0, MAX_NAMED).map(({ id, name }) => `${quote(name, 120)} (${id})`);
  if (waiting.length > MAX_NAMED) named.push(`${waiting.length - MAX_NAMED} more`);
  return `Still blocked on the goal you reopened: ${named.join(", ")}. Now that it is active, their reasons and notes may be untrue, and keeping those current is part of reopening a goal. Before you reply, read the notes of each: only weave_group_list with its goalId shows them. Correct a reason or notes that are no longer true, and leave the rest as they are.`;
}
