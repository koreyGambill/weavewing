import type {
  EnvironmentId,
  GoalCheck,
  GoalDecision,
  Group,
  GroupHistoryChange,
  GroupHistoryPage,
  GroupTrackerLink,
  ScopedThreadRef,
  ThreadId,
} from "@weave/contracts";

type Entry = GroupHistoryPage["entries"][number];
type ActivityValue = GoalDecision | string | ScopedThreadRef | readonly GroupTrackerLink[] | null;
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

/** Returns checks recorded or revised by this change, excluding copies in group snapshots. */
export function changedCheckVersions(change: GroupHistoryChange) {
  if (change.entity !== "group" || !change.after) return [];
  const prior = new Map(change.before?.checks?.map((check) => [check.id, check]));
  return (change.after.checks ?? []).flatMap((after) => {
    // A later version on a newly imported goal is a snapshot, not a local review.
    if (!change.before && after.version !== 1) return [];
    const before = prior.get(after.id) ?? null;
    return before?.version === after.version ? [] : [{ before, after }];
  });
}

/** A plan as it was written down, whether or not some of it had a result by then. */
const plannedNames = (group: Group | null) =>
  group?.plan?.phases.map(({ name }) => name).join(", then ") || null;

function describeCheck(check: GoalCheck) {
  return [
    `Version ${check.version} · ${check.title} · ${check.withdrawn ? "withdrawn" : check.status}`,
    check.summary,
    check.reason && `Reason: ${check.reason}`,
    check.revision && `Revision: ${check.revision}`,
    ...(check.findings ?? []),
  ]
    .filter(Boolean)
    .join("\n");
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
      const name = names.get(membership.groupId) ?? "Unknown";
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
  const updates: string[] = [];
  const label = group.kind === "goal" ? "Goal" : "Arc";
  if (!before || !after) summaries.push(`${label} ${after ? "added" : "removed"} · ${group.name}`);
  if (before && after) {
    if (before.name !== after.name) summaries.push(`Renamed ${before.name} to ${after.name}`);
    if (before.status !== after.status) {
      const status = after.status ? `Marked ${after.status.replaceAll("_", " ")}` : "Reopened";
      updates.push(`${status}${after.statusReason ? `: ${after.statusReason}` : ""}`);
      details.push({
        label: "Status",
        before: before.status?.replaceAll("_", " ") ?? "Derived",
        after: after.status?.replaceAll("_", " ") ?? "Derived",
      });
    }
    if (before.order !== after.order) updates.push("Order changed");
  }

  function record(label: string, summary: string, previous: ActivityValue, next: ActivityValue) {
    if (before && after && !updates.includes(summary)) updates.push(summary);
    details.push({ label, before: previous, after: next });
  }

  const previousNotes = before?.notes || null;
  const nextNotes = after?.notes || null;
  if (previousNotes !== nextNotes) record("Notes", "Notes updated", previousNotes, nextNotes);
  const previousPurpose = before?.purpose ?? null;
  const nextPurpose = after?.purpose ?? null;
  if (previousPurpose !== nextPurpose)
    record("What it is for", "Purpose updated", previousPurpose, nextPurpose);
  const previousPlan = plannedNames(before);
  const nextPlan = plannedNames(after);
  const was = before?.plan;
  const is = after?.plan;
  const saysYouAsked = is?.decidedBy === "user" && is.at !== was?.at;
  const isCleared = is?.cleared === true && !was?.cleared;
  if (previousPlan !== nextPlan || saysYouAsked || isCleared)
    record(
      "Planned phases",
      !nextPlan
        ? "Plan cleared"
        : is?.decidedBy === "user"
          ? "Phases planned, as you asked, its agent says"
          : "Phases planned",
      previousPlan,
      nextPlan,
    );
  const previousReason = before?.statusReason ?? null;
  const nextReason = after?.statusReason ?? null;
  if (previousReason !== nextReason) {
    if (before && after && before.status === after.status && nextReason) {
      updates.push(`Reason changed: ${nextReason}`);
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
      "Parent",
      "Parent changed",
      previousParent ? (names.get(previousParent) ?? "Unknown") : null,
      nextParent ? (names.get(nextParent) ?? "Unknown") : null,
    );
  }

  const previousDecisions = before?.decisions ?? [];
  const nextDecisions = after?.decisions ?? [];
  for (const decision of nextDecisions) {
    const prior = previousDecisions.find((entry) => entry.id === decision.id);
    if (prior?.version === decision.version) continue;
    const action = !prior
      ? "Decision recorded"
      : decision.withdrawn
        ? "Decision withdrawn"
        : prior.withdrawn
          ? "Decision restored"
          : "Decision revised";
    record(action, action, prior ?? null, decision);
  }
  for (const decision of previousDecisions) {
    if (!nextDecisions.some((entry) => entry.id === decision.id))
      record("Decision removed", "Decision removed", decision, null);
  }
  for (const { before: prior, after: check } of changedCheckVersions(change)) {
    const action = check.withdrawn
      ? "Check withdrawn"
      : !prior
        ? "Check recorded"
        : prior.withdrawn
          ? "Check restored"
          : "Check updated";
    record(
      `Check · ${check.title} · Version ${check.version}`,
      `${action} · ${check.title} (${check.withdrawn ? "withdrawn" : check.status})`,
      prior && describeCheck(prior),
      describeCheck(check),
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
  if (updates.length) summaries.push(`${group.name} · ${updates.join(" · ")}`);
  return { summaries, details };
}

/**
 * The user message that started the actor thread's run in which an entry was recorded, when the
 * entry names that run and its thread is one the reader can open. That turn is where the change
 * was written down, not necessarily where a decision was made or an answer finished.
 */
export function recordingTurnTarget(
  entry: {
    readonly actor: Entry["actor"];
    readonly recordingTurn?: Entry["recordingTurn"] | undefined;
  },
  threads: ReadonlyArray<{ readonly environmentId: EnvironmentId; readonly id: ThreadId }>,
) {
  const { actor, recordingTurn } = entry;
  if (actor.kind !== "thread" || recordingTurn === undefined) return null;
  const known = threads.some(
    (thread) => thread.environmentId === actor.environmentId && thread.id === actor.threadId,
  );
  if (!known) return null;
  return {
    thread: { environmentId: actor.environmentId, threadId: actor.threadId },
    messageId: recordingTurn.userMessageId,
  };
}
