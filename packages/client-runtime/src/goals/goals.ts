import {
  goalStatusNeedsReason,
  type EnvironmentId,
  type GoalDecisionSourceState,
  type Group,
  type GroupMembership,
  type GroupProjection,
  type ScopedThreadRef,
} from "@weave/contracts";
import { goalStoppedAt } from "@weave/shared/goalStop";
import { scopedThreadKey } from "../environment/index.ts";
import type { EnvironmentThreadShell } from "../state/models.ts";
import {
  distinctRequests,
  goalRequestIndex,
  goalUnavailableLinks,
  groupRequests,
  questionsReadable,
  type GoalRequest,
  type GoalRequestScope,
  type GoalRequestThread,
} from "./goalRequests.ts";
import {
  assignmentIsLive,
  goalAssignments,
  goalAttention,
  assignmentStateLabel,
  goalRuntime,
  type AssignmentState,
  type AssignmentThread,
} from "./goalRuntime.ts";
import { goalBroken, goalFinished, goalSettled, type GoalState } from "./goalState.ts";

export { goalBroken, goalFinished, goalSettled };
export { repeatableCommandIds } from "./goalState.ts";

export type GoalThread = AssignmentThread;

export function sameThread(a: ScopedThreadRef | null | undefined, b: ScopedThreadRef) {
  return a?.environmentId === b.environmentId && a.threadId === b.threadId;
}

/**
 * What a goal asks of the user, from its recorded status and tagged questions only: tagged
 * questions read "on you", and `needs_you` with none reads "marked". Helper threads never set it;
 * `goalRuntime` reports them apart, so a failed helper cannot mark a goal failed and a recorded
 * `active` never reads as running.
 */
export function goalStatus(goal: Pick<Group, "status">, requests: readonly GoalRequest[]) {
  if (goal.status === "done" || goal.status === "dropped") return { kind: goal.status, count: 0 };
  if (requests.length) return { kind: "on you" as const, count: requests.length };
  if (goal.status === "needs_you") return { kind: "marked" as const, count: 0 };
  return { kind: "open" as const, count: 0 };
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

/** That a goal was dropped, and why when it says so. */
export function goalDropText(goal: Pick<Group, "statusReason">) {
  return goal.statusReason ? `Dropped: ${goal.statusReason}` : "Dropped";
}

/** What a goal marked as needing the user says it needs from them; null when it says nothing. */
export function goalNeed(goal: Pick<Group, "status" | "statusReason">) {
  return goal.status === "needs_you" ? (goal.statusReason ?? null) : null;
}

/** A goal's recorded status in words; null when it has none. */
export function goalStatusLabel(status: string | null) {
  return status === null ? null : status.replaceAll("_", " ");
}

/** Goals counted by recorded status, most pressing first; goals without one count as open. */
export function goalStatusCounts(goals: ReadonlyArray<{ readonly status: string | null }>) {
  const counts = new Map<string | null, number>();
  for (const { status } of goals) counts.set(status, (counts.get(status) ?? 0) + 1);
  const rank = (status: string | null) => {
    const index = GOAL_STATUS_ORDER.indexOf(status);
    return index === -1 ? GOAL_STATUS_ORDER.length : index;
  };
  return [...counts]
    .sort(([a], [b]) => rank(a) - rank(b))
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
export function groupAncestors(groups: readonly Group[], group: Pick<Group, "parentId">) {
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

/** Looks a list up by key, reading each list once: lists of a projection never change in place. */
function lookupBy<T>(keyOf: (item: T) => string | null) {
  const indexes = new WeakMap<readonly T[], Map<string, T[]>>();
  return (items: readonly T[], key: string): readonly T[] => {
    let index = indexes.get(items);
    if (index === undefined) {
      index = new Map();
      for (const item of items) {
        const itemKey = keyOf(item);
        if (itemKey === null) continue;
        const same = index.get(itemKey);
        if (same) same.push(item);
        else index.set(itemKey, [item]);
      }
      indexes.set(items, index);
    }
    return index.get(key) ?? [];
  };
}
const goalsUnder = lookupBy<Group>((group) => (group.kind === "goal" ? group.parentId : null));
const linksTo = lookupBy<GroupMembership>((link) => link.groupId);

/** An initiative's goals, each followed by its subgoals, with their nesting depth. */
export function initiativeGoalTree(groups: readonly Group[], initiative: Group) {
  const children = (parentId: Group["id"], depth: number): { goal: Group; depth: number }[] =>
    [...goalsUnder(groups, parentId)]
      .sort((a, b) => a.order - b.order)
      .flatMap((goal) => [{ goal, depth }, ...children(goal.id, depth + 1)]);
  return children(initiative.id, 0);
}

/** How a goal's subgoals at every depth stand. Dropped ones are counted apart, never as done. */
export function subgoalProgress(subgoals: readonly GoalState[]) {
  const done = subgoals.filter((goal) => goal.status === "done" && !goalBroken(goal)).length;
  const dropped = subgoals.filter((goal) => goal.status === "dropped").length;
  const total = subgoals.length;
  const open = total - done - dropped;
  return {
    done,
    dropped,
    total,
    label: `${done}/${total} parts${dropped ? ` · ${dropped} dropped` : ""}`,
    detail: `${done} of ${total} parts done${dropped ? `, ${dropped} dropped` : ""}${open ? `, ${open} open` : ""}`,
  };
}

/** The finish offer's first sentence, naming dropped subgoals so none reads as a success. */
export function subgoalSummary({ done, dropped }: { done: number; dropped: number }) {
  if (dropped > 0) return `Its parts are settled: ${done || "none"} done, ${dropped} dropped.`;
  if (done === 1) return "Its part is done.";
  return done === 2 ? "Both parts are done." : `All ${done} parts are done.`;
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
  if (!row.subgoals.every(goalSettled)) return null;
  const signature = row.subgoals
    .map((goal) => `${goal.id}:${goal.status}:${goal.statusChangedAt}`)
    .sort()
    .join(",");
  if (signature === dismissed) return null;
  const { done, dropped } = subgoalProgress(row.subgoals);
  return { count: row.subgoals.length, done, dropped, signature };
}

/**
 * The rows to show. With finished goals hidden, one with a question that still waits shows all the
 * same, and one with such a goal or an open one beneath it shows as context, dimmed and outside the
 * counts.
 */
export function visibleGoalRows<R extends Pick<InitiativeGoalRow, "goal" | "requests">>(
  rows: readonly R[],
  showFinished: boolean,
) {
  if (showFinished) return rows.map((row) => ({ row, context: false }));
  const shows = ({ goal, requests }: R) => !goalSettled(goal) || requests.length > 0;
  const byId = new Map(rows.map((row) => [row.goal.id, row]));
  const ancestors = new Set<string>();
  for (const row of rows) {
    if (!shows(row)) continue;
    for (
      let parent = byId.get(row.goal.parentId!);
      parent;
      parent = byId.get(parent.goal.parentId!)
    )
      ancestors.add(parent.goal.id);
  }
  return rows.flatMap((row) =>
    shows(row)
      ? [{ row, context: false }]
      : ancestors.has(row.goal.id)
        ? [{ row, context: true }]
        : [],
  );
}

/** The lead and every thread linked to the initiative or one of its goals, for loading their data. */
export function goalLinkedThreads(projection: GroupProjection, initiative: Group) {
  const groups = new Set([
    initiative.id,
    ...initiativeGoalTree(projection.groups, initiative).map(({ goal }) => goal.id),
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
  /** Builds only this goal's row, for a view that shows one opened goal. */
  only?: Group["id"],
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
  const tree = initiativeGoalTree(projection.groups, initiative);
  const ids = new Set([initiative.id, ...tree.map(({ goal }) => goal.id)]);
  const activityAt =
    projection.memberships
      .filter((link) => ids.has(link.groupId))
      .map((link) => lookup(link.thread)?.updatedAt)
      .filter((time) => time !== undefined)
      .sort((a, b) => Date.parse(b) - Date.parse(a))[0] ?? null;
  const shown = only === undefined ? tree : tree.filter(({ goal }) => goal.id === only);
  return shown.map(({ goal, depth }) => {
    const links = [...linksTo(projection.memberships, goal.id)]
      .sort((a, b) => a.order - b.order)
      .map((link) => ({
        link,
        relation: link.relation,
        shell: lookup(link.thread),
        live: current(link.thread),
      }));
    // Finishing a goal or its initiative answers nothing, so what waits there still does.
    const requests = groupRequests(index, environmentId, goal.id);
    const unavailable = goalUnavailableLinks(
      links.map(({ link, live }) => ({ thread: link.thread, loaded: live !== undefined })),
      scope,
      index,
    );
    const status = goalStatus(goal, requests);
    const assignments = goalAssignments(links);
    const runtime = goalRuntime(assignments);
    // Creating a goal is not activity, so a goal with no run and no status change has no time.
    const statusAt = goal.statusChangedAt;
    const latest: { at: string; kind: "live run" | "past run" | "status" } | null =
      runtime.latestAt !== null &&
      (statusAt === null || Date.parse(runtime.latestAt) >= Date.parse(statusAt))
        ? { at: runtime.latestAt, kind: runtime.latestLive ? "live run" : "past run" }
        : statusAt !== null
          ? { at: statusAt, kind: "status" }
          : null;
    // The tree lists a goal's subgoals right after it, each deeper than the goal.
    const at = tree.findIndex((entry) => entry.goal === goal);
    const end = tree.findIndex((entry, index) => index > at && entry.depth <= depth);
    const subgoals = tree.slice(at + 1, end === -1 ? undefined : end).map((entry) => entry.goal);
    return {
      goal,
      depth,
      subgoals,
      links,
      assignments,
      activityAt,
      status,
      runtime,
      attention: goalAttention(goal, status.kind === "on you" || status.kind === "marked", runtime),
      latest,
      requests,
      unavailable,
      unreadable,
      questionsOn: scope.questionsOn,
    };
  });
}

/** The thread fields that decide whether a thread leads initiatives or helps with a goal. */
type ThreadGoalsShell = Pick<EnvironmentThreadShell, "lineage" | "delegatedFrom">;

/**
 * The goals a thread shows beside its composer: those of the open initiatives it leads, or, for a
 * helper, the one open goal it is a member of. A fork can lead its own initiative.
 */
export type ThreadGoalsView =
  | {
      readonly kind: "lead";
      readonly initiatives: readonly Group[];
      readonly goals: readonly Group[];
    }
  | {
      readonly kind: "helping";
      readonly goal: Group;
      readonly initiative: Group;
      readonly lead: ScopedThreadRef;
    };

function isGoalHelper(thread: Partial<ThreadGoalsShell>) {
  return thread.lineage?.relationshipToParent === "subagent" || thread.delegatedFrom != null;
}

export const STOPPED_BY_YOU = "Stopped by you";

export type GoalStopShell = Partial<
  Pick<EnvironmentThreadShell, "lineage" | "delegatedFrom" | "latestRunStoppedByUserAt">
>;

/** The user's stop that a goal's helpers still stand at, and how it reads; null without one. */
export function goalStop({
  goal,
  assignments,
}: {
  readonly goal: Pick<Group, "status" | "reportedAt" | "homeProject">;
  readonly assignments: ReadonlyArray<{
    readonly relation: GroupMembership["relation"];
    readonly state: AssignmentState;
    readonly at: string | null;
    readonly link: Pick<GroupMembership, "thread" | "createdAt">;
    readonly shell: GoalStopShell | undefined;
  }>;
}) {
  const at = goalStoppedAt(
    goal,
    assignments
      .filter(({ relation }) => relation === "member")
      .map(({ state, at: endedAt, link, shell }) => ({
        helper: shell !== undefined && isGoalHelper(shell),
        elsewhere: link.thread.environmentId !== goal.homeProject.environmentId,
        joinedAt: link.createdAt,
        live: assignmentIsLive(state) || state === "unknown",
        endedAt,
        status: state,
        stoppedAt: shell?.latestRunStoppedByUserAt ?? null,
      })),
  );
  return at === null ? null : { text: STOPPED_BY_YOU, at };
}

export function canLeadInitiative(thread: ThreadGoalsShell) {
  return (
    !isGoalHelper(thread) &&
    !thread.lineage.sideChat &&
    (thread.lineage.parentThreadId == null || thread.lineage.relationshipToParent === "fork")
  );
}

export function threadGoals(
  projection: GroupProjection,
  ref: ScopedThreadRef,
  thread: ThreadGoalsShell,
): ThreadGoalsView | null {
  const initiatives = projection.groups
    .filter(
      (group) =>
        group.kind === "initiative" && group.status !== "done" && sameThread(group.leadThread, ref),
    )
    .sort((a, b) => a.order - b.order);
  if (initiatives.length > 0 && canLeadInitiative(thread)) {
    const goals = initiatives.flatMap((initiative) =>
      initiativeGoalTree(projection.groups, initiative).map(({ goal }) => goal),
    );
    return goals.length === 0 ? null : { kind: "lead", initiatives, goals };
  }
  if (!isGoalHelper(thread)) return null;
  const goal = projection.groups.find(
    (group) =>
      group.kind === "goal" &&
      group.status !== "done" &&
      group.status !== "dropped" &&
      projection.memberships.some(
        (link) =>
          link.groupId === group.id && link.relation === "member" && sameThread(link.thread, ref),
      ),
  );
  const initiative = goal && goalInitiative(projection.groups, goal);
  if (!goal || !initiative?.leadThread) return null;
  return { kind: "helping", goal, initiative, lead: initiative.leadThread };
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

/**
 * Questions tagged with the initiative itself or any of its goals, each once, also once they are
 * finished. A question tagged only with the initiative never reaches a goal line. `unreadable` and
 * `unavailable` say why some may be missing: the environment, or a lead or linked thread, cannot be
 * read in full.
 */
export function initiativeRequests(
  projection: GroupProjection,
  environmentId: EnvironmentId,
  initiative: Group,
  threads: ReadonlyArray<GoalRequestThread>,
  scope: GoalRequestScope,
) {
  const index = goalRequestIndex(threads, scope);
  const groups = [
    initiative,
    ...initiativeGoalTree(projection.groups, initiative).map(({ goal }) => goal),
  ];
  return {
    requests: distinctRequests(groups.map(({ id }) => groupRequests(index, environmentId, id))),
    unreadable: unreadableReason(scope, environmentId),
    unavailable: goalUnavailableLinks(
      goalLinkedThreads(projection, initiative).map((thread) => ({
        thread,
        loaded: threads.some((shell) =>
          sameThread(thread, { environmentId: shell.environmentId, threadId: shell.id }),
        ),
      })),
      scope,
      index,
    ),
  };
}

export type InitiativeGoalRow = ReturnType<typeof initiativeGoals<EnvironmentThreadShell>>[number];

/** Live session states that are work in progress, apart from waiting or stopped on the user. */
const WORKING_STATES: ReadonlySet<string> = new Set(["running", "starting"]);

export type GoalNowKind =
  | "note"
  | "working"
  | "needs you"
  | "waiting"
  | "paused"
  | "blocked"
  | "unknown"
  | "idle"
  | "done"
  | "dropped";

/**
 * What is happening on a goal now: a member session's live state, else its pause or block, else the
 * newer of a session's last run and the lead's note. Only the recorded status says done, never a
 * finished run. `live` means `at` is when the current run started. Callers list questions on you.
 */
export function goalNow({
  goal,
  status,
  assignments,
}: Pick<InitiativeGoalRow, "goal" | "status"> & {
  assignments: ReadonlyArray<
    Pick<InitiativeGoalRow["assignments"][number], "relation" | "state" | "at"> & {
      link: Pick<GroupMembership, "thread" | "createdAt">;
      shell: (GoalStopShell & { readonly title: string }) | undefined;
    }
  >;
}): {
  kind: GoalNowKind;
  environmentId?: EnvironmentId;
  text: string;
  at: string | null;
  live: boolean;
} {
  if (status.kind === "done" || status.kind === "dropped")
    return {
      kind: status.kind,
      text: status.kind === "done" ? "Done" : "Dropped",
      at: goal.statusChangedAt,
      live: false,
    };
  const members = assignments.filter((assignment) => assignment.relation === "member");
  const title = (assignment: (typeof members)[number]) => assignment.shell?.title ?? "A thread";
  const live = members.filter((assignment) => assignmentIsLive(assignment.state));
  const shown =
    live.find(({ state }) => state === "needs approval" || state === "needs input") ??
    live.find(({ state }) => WORKING_STATES.has(state)) ??
    live[0];
  if (shown)
    return {
      kind:
        shown.state === "needs approval" || shown.state === "needs input"
          ? "needs you"
          : WORKING_STATES.has(shown.state)
            ? "working"
            : "waiting",
      text: `${title(shown)} ${shown.state}${live.length > 1 ? ` · +${live.length - 1} more` : ""}`,
      environmentId: shown.link.thread.environmentId,
      at: shown.at,
      live: true,
    };
  const stop = goalStop({ goal, assignments });
  if (stop) return { kind: "paused", ...stop, live: false };
  const halted = goalReason(goal);
  if (goal.status === "paused" || goal.status === "blocked")
    return {
      kind: goal.status,
      text: halted
        ? `${halted.label}: ${halted.reason}`
        : goal.status === "paused"
          ? "Paused"
          : "Blocked",
      at: goal.statusChangedAt,
      live: false,
    };
  if (members.some((assignment) => assignment.state === "unknown"))
    return { kind: "unknown", text: "Thread state unknown", at: null, live: false };
  const past = members.find((assignment) => assignment.at !== null);
  const note = goal.notes.trim().split("\n")[0];
  const noted =
    note &&
    goal.notesEditedAt !== null &&
    (!past || Date.parse(goal.notesEditedAt) > Date.parse(past.at!))
      ? goal.notesEditedAt
      : null;
  if (note && noted) return { kind: "note", text: note, at: noted, live: false };
  if (past)
    return {
      kind: "idle",
      text: `${title(past)} ${assignmentStateLabel(past.state)}`,
      at: past.at,
      live: false,
    };
  return {
    kind: "idle",
    text: members.length > 0 ? "Nothing running" : "No thread linked",
    at: null,
    live: false,
  };
}

/**
 * The strip's summary, workload apart from goals. `incomplete` says some questions cannot be read;
 * `marked` counts needs-you marks with nothing tagged. `working` counts
 * distinct member sessions running or starting. `open` counts open goals, and `recorded`
 * names only statuses such as paused or blocked beside it.
 */
export function goalStripCounts(
  rows: ReadonlyArray<
    Pick<InitiativeGoalRow, "goal" | "status" | "requests" | "unavailable" | "unreadable"> & {
      assignments: ReadonlyArray<
        Pick<InitiativeGoalRow["assignments"][number], "relation" | "state"> & {
          link: { thread: ScopedThreadRef };
        }
      >;
    }
  >,
) {
  const open = rows.filter((row) => !goalSettled(row.goal));
  return {
    incomplete: open.some((row) => row.unavailable.length > 0 || row.unreadable !== null),
    marked: open.filter((row) => row.status.kind === "marked").length,
    working: new Set(
      open.flatMap((row) =>
        row.assignments
          .filter(({ relation, state }) => relation === "member" && WORKING_STATES.has(state))
          .map(({ link }) => scopedThreadKey(link.thread)),
      ),
    ).size,
    open: open.length,
    recorded: goalStatusCounts(
      open
        .filter(({ goal }) => !goalFinished(goal.status) && !UNNAMED_OPEN_STATUSES.has(goal.status))
        .map(({ goal }) => goal),
    ),
  };
}

/** Open statuses the strip folds into its open count: an `active` record says nothing is running. */
const UNNAMED_OPEN_STATUSES: ReadonlySet<string | null> = new Set([null, "active", "needs_you"]);

/** An arc's goals that count: how many are done, and those that are not. Dropped ones are left out. */
export function arcGoals(groups: readonly Group[], arc: Group) {
  const goals = initiativeGoalTree(groups, arc).filter(({ goal }) => goal.status !== "dropped");
  const open = goals.flatMap(({ goal }) => (goalSettled(goal) ? [] : [goal]));
  return { done: goals.length - open.length, total: goals.length, open };
}

const initiativesByThreadCache = new WeakMap<
  GroupProjection,
  ReadonlyMap<string, readonly Group[]>
>();

/** Whether the group is from before its computer stopped answering for its groups. */
export const isLastKnown = (group: object) => "lastKnown" in group;

/** The answer that last known groups were made from. */
const answerOf = new WeakMap<GroupProjection, GroupProjection>();

/** The groups as they last stood. What asked for the user then may be answered by now. */
const lastKnownGroups = (projection: GroupProjection): GroupProjection => {
  const known = {
    ...projection,
    groups: projection.groups.map((group) => ({
      ...group,
      lastKnown: true,
      status: group.status === "needs_you" ? "active" : group.status,
    })),
  };
  answerOf.set(known, projection);
  return known;
};

/**
 * What each computer says of its groups now, or where it says nothing (null) the ones it had, marked
 * as last known. An answer from before it went silent is no new one: a subscription still holds it
 * after a reconnect. One that refuses, or is no longer listed, loses them. One that is still being
 * asked for the first time ("starting") keeps those of the earlier run unmarked.
 */
export function keepLastKnownGroups(
  before: ReadonlyMap<EnvironmentId, GroupProjection>,
  now: Iterable<readonly [EnvironmentId, GroupProjection | "refused" | "starting" | null]>,
): ReadonlyMap<EnvironmentId, GroupProjection> {
  const result = new Map<EnvironmentId, GroupProjection>();
  for (const [environmentId, said] of now) {
    const kept = before.get(environmentId);
    if (said === "refused") continue;
    if (said === "starting") {
      if (kept) result.set(environmentId, kept);
      continue;
    }
    if (said !== null && (!kept || answerOf.get(kept) !== said)) result.set(environmentId, said);
    else if (kept)
      result.set(environmentId, kept.groups.some(isLastKnown) ? kept : lastKnownGroups(kept));
  }
  return result;
}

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
      .sort((a, b) => a.order - b.order)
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

const openGoalsByThreadCache = new WeakMap<
  GroupProjection,
  ReadonlyMap<string, readonly Group[]>
>();

/** The unfinished goals each thread is a member of, in arcs that are still open, by thread key. */
export function openGoalsByThread(
  projection: GroupProjection,
): ReadonlyMap<string, readonly Group[]> {
  const cached = openGoalsByThreadCache.get(projection);
  if (cached) return cached;
  const result = new Map<string, Group[]>();
  const goals = new Map(
    projection.groups
      .filter(
        (group) =>
          group.kind === "goal" &&
          !goalFinished(group.status) &&
          !goalFinished(goalInitiative(projection.groups, group)?.status ?? null),
      )
      .map((goal) => [goal.id, goal]),
  );
  for (const { groupId, relation, thread: member } of projection.memberships) {
    const goal = goals.get(groupId);
    if (goal === undefined || relation !== "member") continue;
    const key = scopedThreadKey(member);
    result.set(key, [...(result.get(key) ?? []), goal]);
  }
  openGoalsByThreadCache.set(projection, result);
  return result;
}

/** Said where an agent recorded a decision as the user's and no words of theirs back it. */
export const DECISION_WITHOUT_WORDS: Record<Exclude<GoalDecisionSourceState, "yours">, string> = {
  unnamed: "No message from you is named for this decision.",
  not_yours: "The source named for this decision isn't from you.",
  unavailable: "The source named for this decision can't be checked.",
};

/** Changes when a goal's decisions do, or a thread they name is changed, rewound or deleted. */
export function decisionSourcesVersion(
  { decisions = [] }: Pick<Group, "decisions">,
  shellOf: (thread: ScopedThreadRef) => Pick<GoalThread, "latestRun" | "updatedAt"> | null,
) {
  return JSON.stringify(
    decisions.map(({ id, version, source }) => {
      const shell = source ? shellOf(source) : null;
      const run = shell?.latestRun;
      // A working thread changes all the time, and its messages not at all.
      const at = run && run.completedAt === null ? null : shell?.updatedAt;
      return [id, version, shell !== null, run?.runId, run?.status, at];
    }),
  );
}
