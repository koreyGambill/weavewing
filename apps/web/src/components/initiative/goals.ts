import type {
  EnvironmentId,
  Group,
  GroupMembership,
  GroupProjection,
  ScopedThreadRef,
} from "@weave/contracts";
import { scopedThreadKey } from "@weave/client-runtime/environment";
import {
  threadRuntimeIsActive,
  type EnvironmentThreadShell,
} from "@weave/client-runtime/state/models";
import {
  distinctRequests,
  goalRequestIndex,
  goalUnavailableLinks,
  groupRequests,
  questionsReadable,
  type GoalRequest,
  type GoalRequestScope,
  type GoalRequestThread,
} from "./goalRequests";

export type GoalThread = Pick<EnvironmentThreadShell, "runtime" | "updatedAt">;

export function sameThread(a: ScopedThreadRef | null | undefined, b: ScopedThreadRef) {
  return a?.environmentId === b.environmentId && a.threadId === b.threadId;
}

/**
 * A goal's status: tagged questions outrank a recorded `active`, and `needs_you` with none reads
 * "marked". Links only say whether helpers work, failed or finished, never what waits on the user.
 * A link with no current `shell` never counts as finished, so the goal reads "unknown" instead.
 */
export function goalStatus(
  goal: Pick<Group, "status">,
  links: ReadonlyArray<{ relation: GroupMembership["relation"]; shell: GoalThread | undefined }>,
  requests: readonly GoalRequest[],
) {
  if (goal.status === "done" || goal.status === "dropped") return { kind: goal.status, count: 0 };
  if (requests.length) return { kind: "on you" as const, count: requests.length };
  if (goal.status === "needs_you") return { kind: "marked" as const, count: 0 };
  if (goal.status === "active") return { kind: "active" as const, count: 0 };
  const helpers = links.filter((link) => link.relation === "member").map((link) => link.shell);
  const working = helpers.filter((thread) => threadRuntimeIsActive(thread?.runtime)).length;
  if (working) return { kind: "working" as const, count: working };
  if (helpers.some((thread) => thread?.runtime?.status === "failed"))
    return { kind: "failed" as const, count: 0 };
  if (links.some((link) => link.shell === undefined)) return { kind: "unknown" as const, count: 0 };
  if (!helpers.length) return { kind: "not started" as const, count: 0 };
  return { kind: "all finished" as const, count: 0 };
}

/** When a goal's notes were last updated or confirmed, or its creation before either. */
export function goalTouchedAt(goal: Pick<Group, "confirmed" | "notesEditedAt" | "createdAt">) {
  const times = [goal.confirmed?.at, goal.notesEditedAt].filter((time) => time != null);
  return times.toSorted((a, b) => Date.parse(b) - Date.parse(a))[0] ?? goal.createdAt;
}

// Read as a string so statuses newer than this client's contract still render.
const GOAL_STATUS_ORDER: ReadonlyArray<string | null> = [
  "needs_you",
  "active",
  null,
  "paused",
  "done",
  "dropped",
];

/** A goal's recorded status in words; null when it has none. */
export function goalStatusLabel(status: string | null) {
  return status === null ? null : status.replaceAll("_", " ");
}

/** Goals counted by recorded status, most pressing first; goals without one count as open. */
export function goalFinished(status: string | null) {
  return status === "done" || status === "dropped";
}

export function goalStatusCounts(goals: ReadonlyArray<{ readonly status: string | null }>) {
  const counts = new Map<string | null, number>();
  for (const { status } of goals) counts.set(status, (counts.get(status) ?? 0) + 1);
  const rank = (status: string | null) => {
    const index = GOAL_STATUS_ORDER.indexOf(status);
    return index === -1 ? GOAL_STATUS_ORDER.length : index;
  };
  return [...counts]
    .toSorted(([a], [b]) => rank(a) - rank(b))
    .map(([status, count]) => ({ status, count, label: goalStatusLabel(status) ?? "open" }));
}

/** A goal unconfirmed this long is stale once its initiative has had activity since. */
export const GOAL_CONFIRMATION_LIMIT_MS = 24 * 60 * 60 * 1000;

/** Confirmation, or for goals from before confirmations, the last notes edit or creation. */
export function goalCheckedAt(goal: Pick<Group, "confirmed" | "notesEditedAt" | "createdAt">) {
  return goal.confirmed?.at ?? goal.notesEditedAt ?? goal.createdAt;
}

export function goalStale(
  goal: Pick<Group, "status" | "confirmed" | "notesEditedAt" | "createdAt">,
  activityAt: string | null,
  now: number,
) {
  if (goal.status === "done" || goal.status === "dropped" || activityAt === null) return false;
  const checked = Date.parse(goalCheckedAt(goal));
  return now - checked > GOAL_CONFIRMATION_LIMIT_MS && Date.parse(activityAt) > checked;
}

/** The lead and every thread linked to the initiative or one of its goals, for loading their data. */
export function goalLinkedThreads(projection: GroupProjection, initiative: Group) {
  const groups = new Set([
    initiative.id,
    ...projection.groups
      .filter((goal) => goal.kind === "goal" && goal.parentId === initiative.id)
      .map((goal) => goal.id),
  ]);
  return [
    ...(initiative.leadThread ? [initiative.leadThread] : []),
    ...projection.memberships.filter((link) => groups.has(link.groupId)).map((link) => link.thread),
  ];
}

/**
 * Why no tagged question of an environment's groups can be read: it is offline, or agent questions
 * are off there. Tags are checked against the question's own environment, so a group's questions all
 * live in the environment that holds the group.
 */
function unreadableReason(scope: GoalRequestScope, environmentId: EnvironmentId) {
  if (!scope.live.has(environmentId)) return "offline" as const;
  return questionsReadable(scope, environmentId) ? null : ("questions off" as const);
}

export function initiativeGoals<T extends GoalThread & GoalRequestThread>(
  projection: GroupProjection,
  environmentId: EnvironmentId,
  initiative: Group,
  threads: readonly T[],
  scope: GoalRequestScope,
) {
  const lookup = (ref: ScopedThreadRef | null) =>
    ref
      ? threads.find((thread) =>
          sameThread(ref, { environmentId: thread.environmentId, threadId: thread.id }),
        )
      : undefined;
  // A shell from an environment that is not live may be a stale cache, so status ignores it.
  const current = (ref: ScopedThreadRef | null) =>
    ref && scope.live.has(ref.environmentId) ? lookup(ref) : undefined;
  const index = goalRequestIndex(threads, scope);
  const unreadable = unreadableReason(scope, environmentId);
  // A finished initiative's goals ask nothing more of the user, whatever their own status.
  const initiativeClosed = goalFinished(initiative.status);
  const goals = projection.groups.filter(
    (goal) => goal.kind === "goal" && goal.parentId === initiative.id,
  );
  const ids = new Set([initiative.id, ...goals.map((goal) => goal.id)]);
  const activityAt =
    projection.memberships
      .filter((link) => ids.has(link.groupId))
      .map((link) => lookup(link.thread)?.updatedAt)
      .filter((time) => time !== undefined)
      .toSorted((a, b) => Date.parse(b) - Date.parse(a))[0] ?? null;
  return goals
    .toSorted((a, b) => a.order - b.order)
    .map((goal) => {
      const links = projection.memberships
        .filter((link) => link.groupId === goal.id)
        .toSorted((a, b) => a.order - b.order)
        .map((link) => ({ link, relation: link.relation, shell: lookup(link.thread) }));
      const currentLinks = links.map(({ link, relation }) => ({
        thread: link.thread,
        relation,
        shell: current(link.thread),
      }));
      // A tag on a finished goal is stale, so it no longer asks anything of the user.
      const requests =
        initiativeClosed || goalFinished(goal.status)
          ? []
          : groupRequests(index, environmentId, goal.id);
      const unavailable = goalUnavailableLinks(
        currentLinks.map(({ thread, shell }) => ({ thread, loaded: shell !== undefined })),
        scope,
        index,
      );
      const status = goalStatus(goal, currentLinks, requests);
      return { goal, links, activityAt, status, requests, unavailable, unreadable };
    });
}

/**
 * Open questions tagged with the initiative itself or any of its open goals, each once. A question
 * tagged only with the initiative stays here and never reaches a goal line. `incomplete` says some
 * of them may be missing: the environment cannot be read, or a lead or linked thread cannot.
 */
export function initiativeRequests(
  projection: GroupProjection,
  environmentId: EnvironmentId,
  initiative: Group,
  threads: ReadonlyArray<GoalRequestThread>,
  scope: GoalRequestScope,
) {
  const index = goalRequestIndex(threads, scope);
  const goals = projection.groups.filter(
    (goal) => goal.kind === "goal" && goal.parentId === initiative.id,
  );
  const ids = new Set([initiative.id, ...goals.map((goal) => goal.id)]);
  const linked = [
    ...(initiative.leadThread ? [initiative.leadThread] : []),
    ...projection.memberships.filter((link) => ids.has(link.groupId)).map((link) => link.thread),
  ];
  const incomplete =
    unreadableReason(scope, environmentId) !== null ||
    goalUnavailableLinks(
      linked.map((thread) => ({
        thread,
        loaded: threads.some((shell) =>
          sameThread(thread, { environmentId: shell.environmentId, threadId: shell.id }),
        ),
      })),
      scope,
      index,
    ).length > 0;
  if (goalFinished(initiative.status)) return { requests: [], incomplete: false };
  const open = [
    initiative.id,
    ...goals.filter((goal) => !goalFinished(goal.status)).map((goal) => goal.id),
  ];
  return {
    requests: distinctRequests(open.map((id) => groupRequests(index, environmentId, id))),
    incomplete,
  };
}

export type InitiativeGoalRow = ReturnType<typeof initiativeGoals<EnvironmentThreadShell>>[number];

/**
 * The goals strip's summary of open goals. `onYou` counts distinct tagged questions; `incomplete`
 * says a linked thread or the environment could not be read, so `onYou` may be short. Goals marked needs you with nothing tagged count apart as
 * `marked`, and the other recorded statuses count as before.
 */
export function goalStripCounts(
  rows: ReadonlyArray<
    Pick<InitiativeGoalRow, "goal" | "status" | "requests" | "unavailable" | "unreadable">
  >,
) {
  const open = rows.filter((row) => !goalFinished(row.goal.status));
  return {
    onYou: distinctRequests(open.map((row) => row.requests)).length,
    incomplete: open.some((row) => row.unavailable.length > 0 || row.unreadable !== null),
    marked: open.filter((row) => row.status.kind === "marked").length,
    recorded: goalStatusCounts(
      open.filter((row) => row.goal.status !== "needs_you").map((row) => row.goal),
    ),
  };
}

const initiativesByThreadCache = new WeakMap<
  GroupProjection,
  ReadonlyMap<string, readonly Group[]>
>();

/** Open initiatives each thread leads or is a member of, keyed by `scopedThreadKey`. */
export function initiativesByThread(
  projection: GroupProjection,
): ReadonlyMap<string, readonly Group[]> {
  const cached = initiativesByThreadCache.get(projection);
  if (cached) return cached;
  const result = new Map<string, Group[]>();
  const initiatives = new Map(
    projection.groups
      .filter((group) => group.kind === "initiative" && group.status !== "done")
      .toSorted((a, b) => a.order - b.order)
      .map((group, rank) => [group.id, { group, rank }]),
  );
  const add = (ref: ScopedThreadRef, group: Group) => {
    const key = scopedThreadKey(ref);
    const list = result.get(key) ?? [];
    if (!list.includes(group)) list.push(group);
    result.set(key, list);
  };
  for (const { group } of initiatives.values()) if (group.leadThread) add(group.leadThread, group);
  for (const link of projection.memberships) {
    const initiative = initiatives.get(link.groupId);
    if (initiative && link.relation === "member") add(link.thread, initiative.group);
  }
  for (const list of result.values()) {
    list.sort((a, b) => (initiatives.get(a.id)?.rank ?? 0) - (initiatives.get(b.id)?.rank ?? 0));
  }
  initiativesByThreadCache.set(projection, result);
  return result;
}
