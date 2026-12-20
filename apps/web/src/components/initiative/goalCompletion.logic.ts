import type { Group, GroupHistoryPage } from "@weave/contracts";

type Entry = GroupHistoryPage["entries"][number];

type GoalCompletionResult = {
  goal: {
    environmentId: Group["homeProject"]["environmentId"];
    initiativeId: Group["id"];
    parentId: Group["parentId"];
    groupId: Group["id"];
  };
  sequence: Entry["sequence"];
  occurredAt: Entry["occurredAt"];
  actor: Entry["actor"];
  recordingTurn?: NonNullable<Entry["recordingTurn"]>;
  notes: Group["notes"];
  tickets: Group["trackerLinks"];
  decisions: NonNullable<Group["decisions"]>;
};

export function findGoalCompletion(
  entries: readonly Entry[],
  initiativeId: Group["id"],
  goal: Pick<Group, "id" | "homeProject" | "status" | "statusChangedAt">,
  beforeCompletion?: number,
): GoalCompletionResult | null {
  for (const { sequence, actor, recordingTurn, occurredAt, changes } of entries) {
    if (beforeCompletion !== undefined && sequence >= beforeCompletion) continue;
    for (const change of changes) {
      if (change.entity !== "group") continue;
      const { before, after } = change;
      if (after?.id !== goal.id || after.kind !== "goal" || after.status !== "done") continue;
      if (before?.id !== goal.id || before.status === "done") continue;
      if (after.homeProject.environmentId !== goal.homeProject.environmentId) continue;
      if (
        beforeCompletion === undefined &&
        goal.status === "done" &&
        after.statusChangedAt !== goal.statusChangedAt
      )
        continue;
      return {
        goal: {
          environmentId: after.homeProject.environmentId,
          initiativeId,
          parentId: after.parentId,
          groupId: after.id,
        },
        sequence,
        actor,
        ...(recordingTurn ? { recordingTurn } : {}),
        occurredAt,
        notes: after.notes,
        decisions: (after.decisions ?? []).filter((record) => !record.withdrawn),
        tickets: after.trackerLinks.filter((link) => link.target === "ticket"),
      };
    }
  }
  return null;
}
