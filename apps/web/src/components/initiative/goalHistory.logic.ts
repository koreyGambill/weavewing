import type { GroupHistoryChange, GroupTrackerLink, ScopedThreadRef } from "@weave/contracts";

type ActivityValue = string | ScopedThreadRef | readonly GroupTrackerLink[] | null;
type ActivityDetail = { label: string; before: ActivityValue; after: ActivityValue };

function sameThread(before: ScopedThreadRef | null, after: ScopedThreadRef | null) {
  return before?.environmentId === after?.environmentId && before?.threadId === after?.threadId;
}

function sameTrackerLink(before: GroupTrackerLink, after: GroupTrackerLink) {
  return (
    before.id === after.id &&
    before.key === after.key &&
    before.target === after.target &&
    before.tracker === after.tracker &&
    before.title === after.title &&
    before.url === after.url
  );
}

export function describeGoalActivity(
  change: GroupHistoryChange,
  names: ReadonlyMap<string, string>,
) {
  const summaries: string[] = [];
  const details: ActivityDetail[] = [];
  if (change.entity === "membership") {
    const { before, after } = change;
    const membership = after ?? before;
    if (membership && before?.relation !== after?.relation) {
      const name = names.get(membership.groupId) ?? "Group";
      const role = membership.relation === "watches" ? "Watcher" : "Helper";
      const action =
        before && after ? "Member role changed" : `${role} ${after ? "added" : "removed"}`;
      summaries.push(`${name} · ${action}`);
      details.push({
        label: "Thread",
        before: before?.thread ?? null,
        after: after?.thread ?? null,
      });
      details.push({
        label: "Role",
        before: before ? (before.relation === "watches" ? "Watching" : "Helping") : null,
        after: after ? (after.relation === "watches" ? "Watching" : "Helping") : null,
      });
    }
    return { summaries, details };
  }

  const { before, after } = change;
  const group = after ?? before;
  if (!group) return { summaries, details };
  const label = group.kind === "goal" ? "Goal" : "Initiative";
  if (!before || !after) summaries.push(`${label} ${after ? "added" : "removed"} · ${group.name}`);
  if (before && after) {
    if (before.name !== after.name) summaries.push(`Renamed ${before.name} to ${after.name}`);
    if (before.status !== after.status) {
      const status = after.status ? `Marked ${after.status.replaceAll("_", " ")}` : "Reopened";
      summaries.push(
        `${group.name} · ${status}${after.statusReason ? `: ${after.statusReason}` : ""}`,
      );
      details.push({
        label: "Status",
        before: before.status?.replaceAll("_", " ") ?? "Derived",
        after: after.status?.replaceAll("_", " ") ?? "Derived",
      });
    }
    if (before.order !== after.order) summaries.push(`${group.name} · Order changed`);
  }

  const groupName = group.name;
  function record(label: string, summary: string, previous: ActivityValue, next: ActivityValue) {
    if (before && after) summaries.push(`${groupName} · ${summary}`);
    details.push({ label, before: previous, after: next });
  }

  const previousNotes = before?.notes || null;
  const nextNotes = after?.notes || null;
  if (previousNotes !== nextNotes) record("Notes", "Notes updated", previousNotes, nextNotes);
  const previousReason = before?.statusReason ?? null;
  const nextReason = after?.statusReason ?? null;
  if (previousReason !== nextReason) {
    if (before && after && before.status === after.status && nextReason) {
      summaries.push(`${groupName} · Reason changed: ${nextReason}`);
    }
    details.push({ label: "Status reason", before: previousReason, after: nextReason });
  }
  const previousLead = before?.leadThread ?? null;
  const nextLead = after?.leadThread ?? null;
  if (!sameThread(previousLead, nextLead))
    record("Leading thread", "Lead changed", previousLead, nextLead);

  const previousParent = before?.parentId ?? null;
  const nextParent = after?.parentId ?? null;
  if (previousParent !== nextParent) {
    record(
      "Parent group",
      "Parent group changed",
      previousParent ? (names.get(previousParent) ?? "Group") : null,
      nextParent ? (names.get(nextParent) ?? "Group") : null,
    );
  }

  const previousLinks = before?.trackerLinks ?? [];
  const nextLinks = after?.trackerLinks ?? [];
  if (
    previousLinks.length !== nextLinks.length ||
    previousLinks.some((link, index) => !sameTrackerLink(link, nextLinks[index]!))
  ) {
    record("Tracker links", "Tracker links changed", previousLinks, nextLinks);
  }
  return { summaries, details };
}
