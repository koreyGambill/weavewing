import {
  goalStatusTakesReason,
  type EnvironmentId,
  type Group,
  type GroupProjection,
  type ScopedThreadRef,
} from "@weave/contracts";
import { assignmentIsLive } from "@weave/client-runtime/goal-runtime";
import type { GoalRequestScope } from "@weave/client-runtime/goal-requests";
import {
  goalFinished,
  goalSettled,
  goalStripCounts,
  initiativeGoals,
  sameThread,
  type InitiativeGoalRow,
} from "@weave/client-runtime/goals";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/models";

export function initiativeKey(environmentId: EnvironmentId, group: Group) {
  return JSON.stringify([environmentId, group.id]);
}

export function initiativeSections<T extends Parameters<typeof initiativeGoals>[3][number]>(
  environmentId: EnvironmentId,
  projection: GroupProjection,
  threads: readonly T[],
  scope: GoalRequestScope,
  thread: ScopedThreadRef | null,
  environmentLabel: string | undefined,
) {
  const linked = new Map(
    projection.memberships
      .filter((membership) => sameThread(thread, membership.thread))
      .toSorted((a, b) => Number(a.relation === "member") - Number(b.relation === "member"))
      .map(({ groupId, relation }) => [groupId, relation]),
  );
  return projection.groups
    .filter((initiative) => initiative.kind === "initiative")
    .toSorted((a, b) => a.order - b.order)
    .map((initiative) => {
      const section = initiativeSection(
        environmentId,
        projection,
        initiative,
        threads,
        scope,
        environmentLabel,
      );
      const relations = [
        linked.get(initiative.id),
        ...section.rows.map(({ goal }) => linked.get(goal.id)),
      ];
      const relation: InitiativeRelation | null =
        thread !== null && sameThread(initiative.leadThread, thread)
          ? "This thread"
          : relations.includes("member")
            ? "Linked"
            : relations.includes("watches")
              ? "Watching"
              : null;
      return { ...section, relation };
    });
}

type InitiativeRelation = "This thread" | "Linked" | "Watching";

/** One arc with its goals, for a view that no thread is chosen in. */
export function initiativeSection<T extends Parameters<typeof initiativeGoals>[3][number]>(
  environmentId: EnvironmentId,
  projection: GroupProjection,
  initiative: Group,
  threads: readonly T[],
  scope: GoalRequestScope,
  environmentLabel: string | undefined,
) {
  const rows = initiativeGoals(projection, environmentId, initiative, threads, scope);
  const counts = goalStripCounts(rows);
  const done = rows.filter(({ goal }) => goal.status === "done" && goalSettled(goal)).length;
  const dropped = rows.length - counts.open - done;
  const closed = goalFinished(initiative.status);
  const members = rows
    .filter(({ goal }) => !goalSettled(goal))
    .flatMap(({ assignments }) => assignments.filter(({ relation }) => relation === "member"));
  const activity = closed
    ? null
    : !scope.live.has(environmentId) ||
        members.some(({ link }) => !scope.live.has(link.thread.environmentId))
      ? "Activity offline"
      : members.some(({ state }) => state === "unknown")
        ? "Activity unconfirmed"
        : counts.working > 0
          ? null
          : members.some(({ state }) => assignmentIsLive(state))
            ? "Queued or waiting"
            : members.length > 0
              ? "Idle"
              : // Members are those of open goals; a finished goal can still have threads.
                rows.length > 0 && counts.open === 0
                ? null
                : "No threads linked";
  return {
    key: initiativeKey(environmentId, initiative),
    initiative,
    environmentId,
    environmentLabel,
    relation: null as InitiativeRelation | null,
    projection,
    rows,
    counts,
    done,
    dropped,
    closed,
    working: closed ? 0 : counts.working,
    activity,
  };
}

export type InitiativeSection = ReturnType<
  typeof initiativeSections<EnvironmentThreadShell>
>[number];
export type InitiativeFilter = "all" | "working" | "finished";

function matchesGoal({ goal, assignments }: InitiativeGoalRow, query: string) {
  const matches = (text?: string | null) => text?.toLowerCase().includes(query);
  return (
    matches(goal.name) ||
    matches(goal.notes) ||
    (goalStatusTakesReason(goal.status) && matches(goal.statusReason)) ||
    goal.trackerLinks.some(
      (link) => matches(link.key) || matches(link.title) || matches(link.url),
    ) ||
    assignments.some(({ relation, shell }) => relation === "member" && matches(shell?.title)) ||
    goal.decisions?.some(
      (decision) =>
        !decision.withdrawn &&
        (matches(decision.choice) ||
          matches(decision.rationale) ||
          matches(decision.alternative) ||
          matches(decision.reconsiderWhen)),
    )
  );
}

export function filterInitiatives(
  sections: readonly InitiativeSection[],
  onlyThread: boolean,
  filter: InitiativeFilter,
  query: string,
) {
  return sections.flatMap((section) => {
    if (onlyThread && section.relation === null) return [];
    if (filter === "working" && section.working === 0) return [];
    const nameMatches = [section.initiative.name, section.environmentLabel].some((name) =>
      name?.toLowerCase().includes(query),
    );
    const rows = section.rows.filter((row) => {
      const { goal, runtime } = row;
      if (!nameMatches && !matchesGoal(row, query)) return false;
      if (filter === "finished") return section.closed || goalSettled(goal);
      if (filter === "working") return !goalSettled(goal) && runtime.running + runtime.starting > 0;
      return true;
    });
    if (rows.length === 0 && (!nameMatches || (filter === "finished" && !section.closed)))
      return [];
    return [{ section, rows }];
  });
}

export function recentInitiativeGoals(
  matches: readonly { section: InitiativeSection; rows: readonly InitiativeGoalRow[] }[],
) {
  return matches
    .flatMap(({ section, rows }) => rows.map((row) => ({ section, row })))
    .sort((a, b) => Date.parse(b.row.goal.updatedAt) - Date.parse(a.row.goal.updatedAt));
}
