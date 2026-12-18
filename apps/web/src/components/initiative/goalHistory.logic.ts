import type { Group, GroupHistoryPage } from "@weave/contracts";

type Entry = GroupHistoryPage["entries"][number];
type Change = Entry["changes"][number];

export function findGoalCompletion(
  entries: readonly Entry[],
  goal: Pick<Group, "id" | "status" | "statusChangedAt">,
) {
  for (const { actor, occurredAt, changes } of entries) {
    for (const change of changes) {
      if (change.entity !== "group") continue;
      const { before, after } = change;
      if (after?.id !== goal.id || after.kind !== "goal" || after.status !== "done") continue;
      if (!before || before.status === "done") continue;
      if (goal.status === "done" && after.statusChangedAt !== goal.statusChangedAt) continue;
      return { actor, occurredAt, notes: after.notes };
    }
  }
  return null;
}

/** Plain-language lines for one history change; empty when nothing a person would notice changed. */
export function describeHistoryChange(
  change: Change,
  names: ReadonlyMap<string, string>,
  threads: ReadonlyMap<string, string>,
) {
  if (change.entity === "membership") {
    const link = change.after ?? change.before;
    if (!link) return [];
    const thread = threads.get(link.thread.threadId) ?? "A thread";
    const name = names.get(link.groupId) ?? "Initiative";
    if (!change.after) return [`${name} · ${thread} was unlinked`];
    if (change.before?.relation === change.after.relation) return [];
    const verb = link.relation === "watches" ? "started watching" : "started helping";
    return [`${name} · ${thread} ${verb}`];
  }
  const { before, after } = change;
  const label = (after ?? before)?.kind === "goal" ? "Goal" : "Initiative";
  if (!before && after) return [`${label} added · ${after.name}`];
  if (before && !after) return [`${label} removed · ${before.name}`];
  if (!before || !after) return [];
  return [
    before.name !== after.name && `Renamed ${before.name} to ${after.name}`,
    before.notes !== after.notes &&
      `${after.name} · ${label === "Goal" ? "Summary" : "Objective"} updated`,
    before.status !== after.status &&
      `${after.name} · ${after.status ? `Marked ${after.status.replaceAll("_", " ")}` : "Reopened"}${after.statusReason ? `: ${after.statusReason}` : ""}`,
    before.status === after.status &&
      after.statusReason &&
      before.statusReason !== after.statusReason &&
      `${after.name} · Reason changed: ${after.statusReason}`,
    before.order !== after.order && `${after.name} · Order changed`,
    before.leadThread?.threadId !== after.leadThread?.threadId && `${after.name} · Lead changed`,
    before.trackerLinks.length !== after.trackerLinks.length &&
      `${after.name} · Tracker links changed`,
  ].filter((description): description is string => Boolean(description));
}
