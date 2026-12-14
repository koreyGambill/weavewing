import {
  goalStatusNeedsReason,
  type EnvironmentId,
  type Group,
  type GroupMembership,
  type GroupProjection,
  type ScopedThreadRef,
} from "@weave/contracts";
import { scopedThreadKey } from "@weave/client-runtime/environment";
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
  if (goal.status === "active") return { kind: "active" as const, count: 0 };
  if (goal.status === "needs_you") return { kind: "on you" as const, count: 0 };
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
  "blocked",
  "paused",
  "done",
  "dropped",
];

export type ReasonStatus = "paused" | "blocked";

/**
 * A paused or blocked goal's status and reason, or null for any other status, so a reason left on
 * another status is never shown as a pause.
 */
export function goalReason(goal: Pick<Group, "status" | "statusReason">) {
  return goalStatusNeedsReason(goal.status) && goal.statusReason
    ? {
        status: goal.status,
        label: goal.status === "paused" ? "Paused" : "Blocked",
        reason: goal.statusReason,
      }
    : null;
}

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

/** A group's parents, nearest first. Stops at a repeated id, so malformed data cannot loop. */
function groupAncestors(groups: readonly Group[], group: Pick<Group, "parentId">) {
  const ancestors: Group[] = [];
  const seen = new Set<string>();
  for (
    let parent = groups.find((candidate) => candidate.id === group.parentId);
    parent && !seen.has(parent.id);
    parent = groups.find((candidate) => candidate.id === parent!.parentId)
  ) {
    seen.add(parent.id);
    ancestors.push(parent);
  }
  return ancestors;
}

/** The initiative a goal belongs to, through any parent goals. */
export function goalInitiative(groups: readonly Group[], goal: Group) {
  const parent = groupAncestors(groups, goal).find((group) => group.kind !== "goal");
  return parent?.kind === "initiative" ? parent : undefined;
}

/** An initiative's goals, each followed by its subgoals, with their nesting depth. */
export function initiativeGoalTree(groups: readonly Group[], initiative: Group) {
  const children = (parentId: Group["id"], depth: number): { goal: Group; depth: number }[] =>
    groups
      .filter((goal) => goal.kind === "goal" && goal.parentId === parentId)
      .toSorted((a, b) => a.order - b.order)
      .flatMap((goal) => [{ goal, depth }, ...children(goal.id, depth + 1)]);
  return children(initiative.id, 0);
}

/** How a goal's subgoals at every depth stand. Dropped ones are counted apart, never as done. */
export function subgoalProgress(subgoals: readonly Pick<Group, "status">[]) {
  const done = subgoals.filter((goal) => goal.status === "done").length;
  const dropped = subgoals.filter((goal) => goal.status === "dropped").length;
  const total = subgoals.length;
  const open = total - done - dropped;
  return {
    done,
    dropped,
    total,
    label: `${done}/${total} done${dropped ? ` · ${dropped} dropped` : ""}`,
    detail: `${done} of ${total} subgoals done${dropped ? `, ${dropped} dropped` : ""}${open ? `, ${open} open` : ""}`,
  };
}

/** The finish offer's first sentence, naming dropped subgoals so none reads as a success. */
export function subgoalSummary({ done, dropped }: { done: number; dropped: number }) {
  if (dropped > 0) return `Its subgoals are settled: ${done || "none"} done, ${dropped} dropped.`;
  if (done === 1) return "Its subgoal is done.";
  return done === 2 ? "Both subgoals are done." : `All ${done} subgoals are done.`;
}

/**
 * Whether to offer finishing an open goal whose subgoals, at every depth, are all done or dropped.
 * A dismissal holds only for the subgoals and settlements it was made against, so reopening one and
 * settling it again asks again.
 */
export function subgoalFinishOffer(
  row: Pick<InitiativeGoalRow, "goal" | "subgoals">,
  dismissed: string | null,
) {
  if (goalFinished(row.goal.status) || row.subgoals.length === 0) return null;
  if (!row.subgoals.every((goal) => goalFinished(goal.status))) return null;
  const signature = row.subgoals
    .map((goal) => `${goal.id}:${goal.status}:${goal.statusChangedAt}`)
    .toSorted()
    .join(",");
  if (signature === dismissed) return null;
  const { done, dropped } = subgoalProgress(row.subgoals);
  return { count: row.subgoals.length, done, dropped, signature };
}

/**
 * The rows to show. With finished goals hidden, a finished goal still shows as context, dimmed and
 * outside the counts, when an open goal sits somewhere beneath it.
 */
export function visibleGoalRows<R extends Pick<InitiativeGoalRow, "goal">>(
  rows: readonly R[],
  showFinished: boolean,
) {
  if (showFinished) return rows.map((row) => ({ row, context: false }));
  const byId = new Map(rows.map((row) => [row.goal.id, row]));
  const ancestors = new Set<string>();
  for (const row of rows) {
    if (goalFinished(row.goal.status)) continue;
    for (
      let parent = byId.get(row.goal.parentId!);
      parent;
      parent = byId.get(parent.goal.parentId!)
    )
      ancestors.add(parent.goal.id);
  }
  return rows.flatMap((row) =>
    !goalFinished(row.goal.status)
      ? [{ row, context: false }]
      : ancestors.has(row.goal.id)
        ? [{ row, context: true }]
        : [],
  );
}

/** Every thread linked to one of the initiative's goals, for loading their data. */
export function goalLinkedThreads(projection: GroupProjection, initiative: Group) {
  const goals = new Set(
    initiativeGoalTree(projection.groups, initiative).map(({ goal }) => goal.id),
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
  const tree = initiativeGoalTree(projection.groups, initiative);
  const scope = new Set([initiative.id, ...tree.map(({ goal }) => goal.id)]);
  const activityAt =
    projection.memberships
      .filter((link) => scope.has(link.groupId))
      .map((link) => lookup(link.thread)?.updatedAt)
      .filter((time) => time !== undefined)
      .toSorted((a, b) => Date.parse(b) - Date.parse(a))[0] ?? null;
  return tree.map(({ goal, depth }) => {
    const links = projection.memberships
      .filter((link) => link.groupId === goal.id)
      .toSorted((a, b) => a.order - b.order)
      .map((link) => ({ link, relation: link.relation, shell: lookup(link.thread) }));
    const status = goalStatus(
      goal,
      lead,
      links.map(({ link, relation }) => ({ relation, shell: current(link.thread) })),
    );
    const subgoals = tree
      .filter((entry) =>
        groupAncestors(projection.groups, entry.goal).some((parent) => parent.id === goal.id),
      )
      .map((entry) => entry.goal);
    return { goal, depth, subgoals, links, activityAt, status };
  });
}

/** Orders of the shown goals beside this one under the same parent, for moving it up or down. */
export function siblingOrders(
  rows: readonly Pick<InitiativeGoalRow, "goal">[],
  row: Pick<InitiativeGoalRow, "goal">,
) {
  const siblings = rows.filter((other) => other.goal.parentId === row.goal.parentId);
  const index = siblings.findIndex((other) => other.goal.id === row.goal.id);
  return {
    previousOrder: siblings[index - 1]?.goal.order,
    nextOrder: siblings[index + 1]?.goal.order,
  };
}

export type InitiativeGoalRow = ReturnType<typeof initiativeGoals<EnvironmentThreadShell>>[number];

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
