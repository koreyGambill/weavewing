import type { Group, GroupMembership, GroupProjection, ScopedThreadRef } from "@weave/contracts";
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

export function initiativeGoals(
  projection: GroupProjection,
  initiative: Group,
  threads: readonly EnvironmentThreadShell[],
) {
  const lookup = (ref: ScopedThreadRef | null) =>
    ref
      ? threads.find((thread) =>
          sameThread(ref, { environmentId: thread.environmentId, threadId: thread.id }),
        )
      : undefined;
  const lead = lookup(initiative.leadThread);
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
      return { goal, links, stale, status: goalStatus(goal, lead, links) };
    });
}
