import type {
  EnvironmentId,
  Group,
  GroupMembership,
  GroupProjection,
  ScopedThreadRef,
} from "@weave/contracts";
import {
  threadRuntimeIsActive,
  type EnvironmentThreadShell,
} from "@weave/client-runtime/state/models";

export type GoalThread = Pick<
  EnvironmentThreadShell,
  | "hasPendingApprovals"
  | "hasPendingUserInput"
  | "waiting"
  | "waitingCounts"
  | "runtime"
  | "updatedAt"
>;

export function sameThread(a: ScopedThreadRef | null | undefined, b: ScopedThreadRef) {
  return a?.environmentId === b.environmentId && a.threadId === b.threadId;
}

function needsUser(thread: GoalThread | undefined) {
  return Boolean(
    thread?.hasPendingApprovals ||
    thread?.hasPendingUserInput ||
    (thread?.waitingCounts?.question ??
      thread?.waiting?.some(
        (item) => item.kind === "question" && item.state === "open" && !item.sent,
      )),
  );
}

/**
 * Derives a goal's status from its linked threads. A link whose `shell` is `undefined` has no
 * current data (not loaded yet, or its environment is not live), so it never counts as finished:
 * the goal reads "unknown" unless known threads already show it needs the user, is working, or failed.
 */
export function goalStatus(
  goal: Pick<Group, "status">,
  lead: GoalThread | undefined,
  links: ReadonlyArray<{ relation: GroupMembership["relation"]; shell: GoalThread | undefined }>,
) {
  if (goal.status === "done" || goal.status === "dropped") return { kind: goal.status, count: 0 };
  const helpers = links.filter((link) => link.relation === "member").map((link) => link.shell);
  if (needsUser(lead) || helpers.some(needsUser)) return { kind: "on you" as const, count: 0 };
  if (links.some((link) => link.relation === "watches" && needsUser(link.shell))) {
    return { kind: "blocked" as const, count: 0 };
  }
  const count = helpers.filter((thread) => threadRuntimeIsActive(thread?.runtime)).length;
  if (count) return { kind: "working" as const, count };
  if (helpers.some((thread) => thread?.runtime?.status === "failed"))
    return { kind: "failed" as const, count: 0 };
  if (links.some((link) => link.shell === undefined)) return { kind: "unknown" as const, count: 0 };
  if (!helpers.length) return { kind: "not started" as const, count: 0 };
  return { kind: "all finished" as const, count: 0 };
}

export function mostPressing<
  T extends { goal: Pick<Group, "updatedAt">; status: ReturnType<typeof goalStatus> },
>(rows: readonly T[]) {
  const rank = (row: T) =>
    row.status.kind === "on you" ? 0 : row.status.kind === "blocked" ? 1 : 2;
  return rows
    .filter(({ status }) => status.kind !== "done" && status.kind !== "dropped")
    .toSorted(
      (a, b) => rank(a) - rank(b) || Date.parse(b.goal.updatedAt) - Date.parse(a.goal.updatedAt),
    )[0];
}

/** Every thread linked to one of the initiative's goals, for loading their data. */
export function goalLinkedThreads(projection: GroupProjection, initiative: Group) {
  const goals = new Set(
    projection.groups
      .filter((goal) => goal.kind === "goal" && goal.parentId === initiative.id)
      .map((goal) => goal.id),
  );
  return projection.memberships
    .filter((link) => goals.has(link.groupId))
    .map((link) => link.thread);
}

export function initiativeGoals<
  T extends GoalThread & Pick<EnvironmentThreadShell, "environmentId" | "id">,
>(
  projection: GroupProjection,
  initiative: Group,
  threads: readonly T[],
  liveEnvironments: ReadonlySet<EnvironmentId>,
) {
  const lookup = (ref: ScopedThreadRef | null) =>
    ref
      ? threads.find((thread) =>
          sameThread(ref, { environmentId: thread.environmentId, threadId: thread.id }),
        )
      : undefined;
  // A shell from an environment that is not live may be a stale cache, so status ignores it.
  const current = (ref: ScopedThreadRef | null) =>
    ref && liveEnvironments.has(ref.environmentId) ? lookup(ref) : undefined;
  const lead = current(initiative.leadThread);
  return projection.groups
    .filter((goal) => goal.kind === "goal" && goal.parentId === initiative.id)
    .toSorted((a, b) => a.order - b.order)
    .map((goal) => {
      const links = projection.memberships
        .filter((link) => link.groupId === goal.id)
        .toSorted((a, b) => a.order - b.order)
        .map((link) => ({ link, relation: link.relation, shell: lookup(link.thread) }));
      const stale =
        goal.notesEditedAt !== null &&
        links.some(
          ({ relation, shell }) =>
            relation === "member" &&
            shell !== undefined &&
            Date.parse(shell.updatedAt) > Date.parse(goal.notesEditedAt ?? ""),
        );
      const status = goalStatus(
        goal,
        lead,
        links.map(({ link, relation }) => ({ relation, shell: current(link.thread) })),
      );
      return { goal, links, stale, status };
    });
}

export type InitiativeGoalRow = ReturnType<typeof initiativeGoals<EnvironmentThreadShell>>[number];
