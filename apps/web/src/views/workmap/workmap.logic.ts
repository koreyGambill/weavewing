import { toServerClock } from "@weave/client-runtime/clock";
import { scopedThreadKey, scopeThreadRef } from "@weave/client-runtime/environment";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/models";
import type {
  EnvironmentId,
  Group,
  GroupId,
  GroupProjection,
  ProjectId,
  ScopedThreadRef,
} from "@weave/contracts";

import {
  hasUnseenCompletion,
  resolveSidebarRowStatus,
  resolveSidebarThreadStatus,
} from "../../components/Sidebar.logic";
import { groupRequests, type GoalRequestIndex } from "@weave/client-runtime/goal-requests";
import { visibleThreadPullRequests } from "@weave/shared/threadPullRequests";
import { goalFinished, initiativeGoalTree } from "@weave/client-runtime/goals";
import { threadWorkStatus, type WorkStatus } from "@weave/client-runtime/work-status";
import {
  threadNeedsUser,
  withThreadActivity,
  type ThreadActivity,
} from "@weave/client-runtime/thread-activity";

/** A wait older than this marks its thread stalled. */
export const WORKMAP_STALL_LIMIT_MS = 60 * 60 * 1000;

export type WorkmapThreadInput = Pick<
  EnvironmentThreadShell,
  | "environmentId"
  | "id"
  | "projectId"
  | "title"
  | "lineage"
  | "delegatedFrom"
  | "runtime"
  | "blockedOnThreadWait"
  | "awaitedThreads"
  | "hasPendingApprovals"
  | "hasPendingUserInput"
  | "pendingSubagentRequest"
  | "waiting"
  | "waitingCounts"
  | "goal"
  | "createdAt"
  | "archivedAt"
  | "deletedAt"
  | "settledOverride"
> &
  Partial<
    Pick<EnvironmentThreadShell, "modelSelection" | "delegateRole" | "latestRun" | "pullRequests">
  > & {
    readonly latestRunReactionOnly?: boolean;
    readonly lastVisitedAt?: string | null | undefined;
  };

/** One project, or every project when null. */
export interface WorkmapScope {
  readonly environmentId: EnvironmentId;
  readonly projectId?: ProjectId;
}

function matchesScope(thread: WorkmapThreadInput, scope: WorkmapScope | null): boolean {
  return (
    scope === null ||
    (thread.environmentId === scope.environmentId &&
      (scope.projectId === undefined || thread.projectId === scope.projectId))
  );
}

export type WorkmapThreadState =
  | "working"
  | "waiting"
  | "needs-you"
  | "idle"
  /** It was at work when its computer went out of reach. */
  | "unknown"
  | "settled";

/** A goal the thread works toward: an initiative goal it belongs to, or its provider goal. */
export interface WorkmapWorkItem {
  readonly key: string;
  readonly title: string;
  readonly done: boolean;
  /** The status recorded for it, which its mark falls back on. */
  readonly status: WorkStatus;
}

export interface WorkmapWait {
  /** The awaited thread's key, unique among one thread's waits. */
  readonly key: string;
  /** The awaited thread's key when the map shows it. */
  readonly targetKey: string | null;
  /** The awaited thread's title when this client knows it. */
  readonly title: string | null;
  /** The thread delegated the awaited work. */
  readonly delegated: boolean;
  /** The awaited thread failed, so the wait cannot end on its own. */
  readonly failing: boolean;
}

export interface WorkmapThread {
  readonly key: string;
  readonly ref: ScopedThreadRef;
  readonly title: string;
  readonly state: WorkmapThreadState;
  /** The mark that shows it, which also says when its goals are held up. */
  readonly status: WorkStatus;
  /** Its environment can be reached, so its state describes now. */
  readonly live: boolean;
  /** The initiative's lead thread. */
  readonly lead: boolean;
  /** The parent this subagent or delegated thread sits under, when the map shows it. */
  readonly parentKey: string | null;
  readonly depth: number;
  readonly workItems: ReadonlyArray<WorkmapWorkItem>;
  readonly waits: ReadonlyArray<WorkmapWait>;
  /**
   * When the blocking wait began, approximated by the runtime's last change, which is never
   * earlier than the wait; null when the thread is not blocked.
   */
  readonly waitingSince: string | null;
  readonly stalled: boolean;
  readonly openQuestions: number;
  /** Subagents and delegated threads under this one on the map. */
  readonly childCount: number;
}

export interface WorkmapLane {
  readonly key: string;
  /** Null for the lane of threads in no initiative. */
  readonly initiative: Pick<Group, "id" | "name" | "status"> | null;
  /** Parents first, each followed by its subagents and delegated threads. */
  readonly threads: ReadonlyArray<WorkmapThread>;
}

export interface WorkmapModel {
  readonly lanes: ReadonlyArray<WorkmapLane>;
  readonly stalledCount: number;
  /** Settled threads in scope that the map leaves out. */
  readonly hiddenSettledCount: number;
}

export const NO_INITIATIVE_LANE_KEY = "no-initiative";

interface ThreadEntry {
  readonly input: WorkmapThreadInput;
  readonly key: string;
  readonly parentKey: string | null;
}

interface ResolvedThread {
  readonly entry: ThreadEntry;
  /** The lane of the thread's root, which its subagents and delegated threads share. */
  readonly placement: Placement | undefined;
  readonly shown: Omit<WorkmapThread, "parentKey" | "depth" | "childCount" | "stalled" | "waits">;
}

interface Placement {
  readonly initiative: Group;
  readonly lead: boolean;
  readonly order: number;
}

const groupKey = (environmentId: EnvironmentId, id: Group["id"]) => `${environmentId}:${id}`;

function threadKeyOf(thread: Pick<WorkmapThreadInput, "environmentId" | "id">): string {
  return scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
}

function parentKeyOf(thread: WorkmapThreadInput): string | null {
  if (thread.lineage.relationshipToParent === "subagent" && thread.lineage.parentThreadId) {
    return scopedThreadKey(scopeThreadRef(thread.environmentId, thread.lineage.parentThreadId));
  }
  if (thread.delegatedFrom) {
    return scopedThreadKey(
      scopeThreadRef(thread.delegatedFrom.environmentId, thread.delegatedFrom.threadId),
    );
  }
  return null;
}

function openQuestionCount(thread: WorkmapThreadInput): number {
  if (thread.waitingCounts) return thread.waitingCounts.question;
  return (thread.waiting ?? []).filter(
    (item) => item.kind === "question" && item.state === "open" && item.sent !== true,
  ).length;
}

function resolveState(
  thread: WorkmapThreadInput,
  needsYou: boolean,
  activity: ThreadActivity | undefined,
): WorkmapThreadState {
  if (thread.settledOverride === "settled") return "settled";
  if (needsYou) return "needs-you";
  switch (
    withThreadActivity(
      resolveSidebarRowStatus({ ...thread, latestRun: thread.latestRun ?? null }),
      activity,
    )
  ) {
    case "waiting":
      return "waiting";
    case "preparing":
    case "working":
      return "working";
    default:
      return activity === "unknown" ? "unknown" : "idle";
  }
}

function compareGroups(left: Group, right: Group): number {
  return (
    left.order - right.order ||
    left.name.localeCompare(right.name) ||
    left.id.localeCompare(right.id) ||
    left.homeProject.environmentId.localeCompare(right.homeProject.environmentId)
  );
}

function compareThreads(left: WorkmapThreadInput, right: WorkmapThreadInput): number {
  return (
    left.createdAt.localeCompare(right.createdAt) ||
    left.id.localeCompare(right.id) ||
    left.environmentId.localeCompare(right.environmentId)
  );
}

function recordedWorkStatus(status: string | null): WorkStatus {
  switch (status) {
    case "needs_you":
      return "needs you";
    case "blocked":
    case "paused":
    case "done":
    case "dropped":
      return status;
    default:
      return "open";
  }
}

/** The nearest initiative at or above a group, guarding against a malformed parent cycle. */
function initiativeOf(group: Group, byKey: ReadonlyMap<string, Group>): Group | null {
  const environmentId = group.homeProject.environmentId;
  const seen = new Set<string>();
  let current: Group | undefined = group;
  while (current && !seen.has(current.id)) {
    if (current.kind === "initiative") return current;
    seen.add(current.id);
    current =
      current.parentId === null ? undefined : byKey.get(groupKey(environmentId, current.parentId));
  }
  return null;
}

function better(candidate: Placement, current: Placement | undefined): boolean {
  if (current === undefined) return true;
  const byInitiative = compareGroups(candidate.initiative, current.initiative);
  if (byInitiative !== 0) return byInitiative < 0;
  if (candidate.lead !== current.lead) return candidate.lead;
  return candidate.order < current.order;
}

/**
 * Builds the workmap from client state: one lane per initiative with threads in scope, then a
 * lane for threads in none. Subagents and delegated threads sit under their parent in the
 * parent's lane. The same input always yields the same order.
 */
export function buildWorkmap(input: {
  readonly threads: ReadonlyArray<WorkmapThreadInput>;
  readonly groups: ReadonlyMap<EnvironmentId, Pick<GroupProjection, "groups" | "memberships">>;
  readonly scope: WorkmapScope | null;
  readonly showSettled: boolean;
  readonly now: number;
  readonly focusKey?: string | undefined;
  /** What each thread and its helpers do now, by thread key. */
  readonly activities: ReadonlyMap<string, ThreadActivity>;
  /** The environments that show waiting cards; the others keep their questions to themselves. */
  readonly questionsOn: ReadonlyArray<EnvironmentId>;
  /** The environments that can be reached; what the others say is what was last known. */
  readonly live: ReadonlySet<EnvironmentId>;
}): WorkmapModel {
  const entries = new Map<string, ThreadEntry>();
  for (const thread of input.threads) {
    if (thread.archivedAt !== null || thread.deletedAt !== null) continue;
    if (thread.lineage.sideChat === true) continue;
    const key = threadKeyOf(thread);
    entries.set(key, { input: thread, key, parentKey: parentKeyOf(thread) });
  }
  const parentOf = (entry: ThreadEntry) =>
    entry.parentKey === null ? undefined : entries.get(entry.parentKey);
  const rootOf = (entry: ThreadEntry) => {
    const seen = new Set<string>([entry.key]);
    let current = entry;
    for (let parent = parentOf(current); parent && !seen.has(parent.key);) {
      seen.add(parent.key);
      current = parent;
      parent = parentOf(current);
    }
    return current;
  };

  const groupsByKey = new Map<string, Group>();
  for (const [environmentId, projection] of input.groups) {
    for (const group of projection.groups)
      groupsByKey.set(groupKey(environmentId, group.id), group);
  }
  const placements = new Map<string, Placement>();
  const goalsByThread = new Map<string, Group[]>();
  const place = (threadKey: string, placement: Placement) => {
    if (better(placement, placements.get(threadKey))) placements.set(threadKey, placement);
  };
  for (const [environmentId, projection] of input.groups) {
    for (const group of projection.groups) {
      if (group.kind !== "initiative" || group.leadThread === null) continue;
      place(scopedThreadKey(group.leadThread), { initiative: group, lead: true, order: -1 });
    }
    for (const membership of projection.memberships) {
      if (membership.relation !== "member") continue;
      const group = groupsByKey.get(groupKey(environmentId, membership.groupId));
      if (!group) continue;
      const threadKey = scopedThreadKey(membership.thread);
      if (group.kind === "goal") {
        goalsByThread.set(threadKey, [...(goalsByThread.get(threadKey) ?? []), group]);
      }
      const initiative = initiativeOf(group, groupsByKey);
      if (initiative) place(threadKey, { initiative, lead: false, order: membership.order });
    }
  }

  const resolved = new Map<string, ResolvedThread>();
  let hiddenSettledCount = 0;
  for (const entry of entries.values()) {
    const root = rootOf(entry);
    if (!matchesScope(root.input, input.scope)) continue;
    const thread = entry.input;
    const questionsOn = input.questionsOn.includes(thread.environmentId);
    const openQuestions =
      questionsOn && input.live.has(thread.environmentId) ? openQuestionCount(thread) : 0;
    const activity = input.activities.get(entry.key);
    const live = input.live.has(thread.environmentId);
    const needsYou = threadNeedsUser(thread, questionsOn);
    const finished = hasUnseenCompletion({ ...thread, latestRun: thread.latestRun ?? null });
    const known = resolveState(thread, live && needsYou, activity);
    const goalsKnown = input.groups.has(thread.environmentId);
    const state =
      !live && known === "idle" && (needsYou || (finished && !goalsKnown)) ? "unknown" : known;
    if (state === "settled" && !input.showSettled && entry.key !== input.focusKey) {
      hiddenSettledCount += 1;
      continue;
    }
    const goals = (goalsByThread.get(entry.key) ?? []).toSorted(compareGroups);
    const workItems: WorkmapWorkItem[] = goals.map((goal) => ({
      key: `goal:${goal.id}`,
      title: goal.name,
      done: goalFinished(goal.status),
      status: recordedWorkStatus(goal.status),
    }));
    if (thread.goal) {
      workItems.push({
        key: "provider-goal",
        title: thread.goal.objective,
        done: thread.goal.status === "complete",
        status:
          thread.goal.status === "complete"
            ? "done"
            : thread.goal.status === "active"
              ? activity === "working"
                ? "working"
                : "open"
              : thread.goal.status === "paused"
                ? "paused"
                : "blocked",
      });
    }
    const blocked = thread.runtime?.status === "running" && thread.blockedOnThreadWait === true;
    const placement = placements.get(root.key);
    resolved.set(entry.key, {
      entry,
      placement,
      shown: {
        key: entry.key,
        ref: scopeThreadRef(thread.environmentId, thread.id),
        title: thread.title,
        state,
        live,
        status:
          state === "settled"
            ? "open"
            : (threadWorkStatus({
                needsYou,
                activity,
                finished: known === "idle" && finished,
                goals: goals.filter(({ status }) => !goalFinished(status)),
                live,
                goalsKnown,
              }) ?? "open"),
        lead: placement?.lead === true && root === entry,
        workItems,
        waitingSince: blocked ? (thread.runtime?.updatedAt ?? null) : null,
        openQuestions,
      },
    });
  }

  const shownParentOf = (entry: ThreadEntry): ResolvedThread | null => {
    if (input.focusKey !== undefined) return resolved.get(entry.parentKey ?? "") ?? null;
    const seen = new Set<string>([entry.key]);
    for (let parent = parentOf(entry); parent && !seen.has(parent.key); parent = parentOf(parent)) {
      const shown = resolved.get(parent.key);
      if (shown) return shown;
      seen.add(parent.key);
    }
    return null;
  };
  const roots: ResolvedThread[] = [];
  const children = new Map<string, ResolvedThread[]>();
  for (const thread of resolved.values()) {
    const parent = shownParentOf(thread.entry);
    if (parent === null) roots.push(thread);
    else children.set(parent.entry.key, [...(children.get(parent.entry.key) ?? []), thread]);
  }
  const byCreation = (left: ResolvedThread, right: ResolvedThread) =>
    compareThreads(left.entry.input, right.entry.input);

  let stalledCount = 0;
  const visited = new Set<string>();
  const lanes = new Map<string, { initiative: Group | null; threads: WorkmapThread[] }>();
  const visit = (
    thread: ResolvedThread,
    depth: number,
    parentKey: string | null,
    lane: WorkmapThread[],
  ) => {
    if (visited.has(thread.entry.key)) return;
    visited.add(thread.entry.key);
    const shell = thread.entry.input;
    const waits: WorkmapWait[] =
      thread.shown.waitingSince === null
        ? []
        : (shell.awaitedThreads ?? []).map((awaited) => {
            const targetKey = threadKeyOf({
              environmentId: shell.environmentId,
              id: awaited.threadId,
            });
            const target = entries.get(targetKey)?.input;
            const targetStatus = target ? resolveSidebarThreadStatus(target) : null;
            return {
              key: targetKey,
              targetKey: resolved.has(targetKey) ? targetKey : null,
              title: target?.title ?? null,
              delegated: awaited.delegated,
              failing: targetStatus === "failed" || targetStatus === "limited",
            };
          });
    const since = thread.shown.waitingSince;
    const activity = input.activities.get(thread.entry.key);
    const { state } = thread.shown;
    const stalled =
      since !== null &&
      // Only a wait can stall, not a thread whose helper still runs or whose computer is away.
      (state === "waiting" ||
        (state === "needs-you" && activity !== "working" && activity !== "unknown")) &&
      (input.now - Date.parse(since) > WORKMAP_STALL_LIMIT_MS ||
        waits.some((wait) => wait.failing));
    if (stalled) stalledCount += 1;
    const childThreads = (children.get(thread.entry.key) ?? []).toSorted(byCreation);
    lane.push({
      ...thread.shown,
      // One that has waited too long is stuck, unless it can go on as soon as the user answers.
      ...(stalled && state === "waiting" ? { status: "blocked" as const } : {}),
      parentKey,
      depth,
      waits,
      stalled,
      childCount: childThreads.length,
    });
    for (const child of childThreads) visit(child, depth + 1, thread.entry.key, lane);
  };

  roots.sort((left, right) => {
    const leftPlacement = left.placement;
    const rightPlacement = right.placement;
    if (leftPlacement && rightPlacement) {
      const byLane = compareGroups(leftPlacement.initiative, rightPlacement.initiative);
      if (byLane !== 0) return byLane;
      if (leftPlacement.lead !== rightPlacement.lead) return leftPlacement.lead ? -1 : 1;
      const byOrder = leftPlacement.order - rightPlacement.order;
      if (byOrder !== 0) return byOrder;
    } else if (leftPlacement || rightPlacement) {
      return leftPlacement ? -1 : 1;
    }
    return byCreation(left, right);
  });
  const addLaneThread = (root: ResolvedThread) => {
    const laneKey = root.placement
      ? groupKey(root.placement.initiative.homeProject.environmentId, root.placement.initiative.id)
      : NO_INITIATIVE_LANE_KEY;
    const lane = lanes.get(laneKey) ?? {
      initiative: root.placement?.initiative ?? null,
      threads: [],
    };
    lanes.set(laneKey, lane);
    visit(
      root,
      0,
      input.focusKey === undefined ? null : (shownParentOf(root.entry)?.entry.key ?? null),
      lane.threads,
    );
  };
  for (const root of roots) addLaneThread(root);
  for (const thread of resolved.values()) {
    if (!visited.has(thread.entry.key)) addLaneThread(thread);
  }

  return {
    lanes: [...lanes].map(([key, lane]) => ({
      key,
      initiative: lane.initiative
        ? { id: lane.initiative.id, name: lane.initiative.name, status: lane.initiative.status }
        : null,
      threads: lane.threads,
    })),
    stalledCount,
    hiddenSettledCount,
  };
}

export function isFinishedGoal(status: string | null) {
  return status === "done" || status === "dropped";
}

export function buildInitiativeRows({
  threads,
  groups,
  scope,
  requests,
  showSettled = true,
  focusKey,
  flowKeys,
}: Pick<Parameters<typeof buildWorkmap>[0], "threads" | "groups" | "scope" | "focusKey"> & {
  /** Questions explicitly tagged with each goal, as the goals strip reads them. */
  readonly requests: GoalRequestIndex;
  readonly flowKeys?: ReadonlySet<string>;
  readonly showSettled?: boolean;
}) {
  const threadsByKey = new Map(
    threads
      .filter(
        (thread) =>
          thread.archivedAt === null && thread.deletedAt === null && !thread.lineage.sideChat,
      )
      .map((thread) => [threadKeyOf(thread), thread]),
  );
  const childrenByParent = new Map<string, string[]>();
  for (const [key, thread] of threadsByKey) {
    const parent = parentKeyOf(thread);
    if (!parent) continue;
    const children = childrenByParent.get(parent) ?? [];
    children.push(key);
    childrenByParent.set(parent, children);
  }
  const exactMembers = new Map<string, Set<string>>();
  const goalsByMember = new Map<string, Set<string>>();
  for (const [environmentId, projection] of groups) {
    const goalIds = new Set(
      projection.groups.filter(({ kind }) => kind === "goal").map(({ id }) => id),
    );
    for (const membership of projection.memberships) {
      if (membership.relation !== "member" || !goalIds.has(membership.groupId)) continue;
      const goalKey = groupKey(environmentId, membership.groupId);
      const memberKey = scopedThreadKey(membership.thread);
      const members = exactMembers.get(goalKey) ?? new Set<string>();
      members.add(memberKey);
      exactMembers.set(goalKey, members);
      const assignments = goalsByMember.get(memberKey) ?? new Set<string>();
      assignments.add(goalKey);
      goalsByMember.set(memberKey, assignments);
    }
  }
  function hasUnambiguousOpenLink(environmentId: EnvironmentId, goal: Group): boolean {
    const candidates = [...(exactMembers.get(groupKey(environmentId, goal.id)) ?? [])].flatMap(
      (key) => {
        const thread = threadsByKey.get(key);
        if (!thread || thread.settledOverride === "settled") return [];
        return visibleThreadPullRequests(thread.pullRequests ?? [])
          .filter(({ snapshot }) => snapshot === null || snapshot.state === "open")
          .map(({ snapshot }) => ({ key, thread, snapshot }));
      },
    );
    const [candidate] = candidates;
    return (
      candidates.length === 1 &&
      candidate?.snapshot?.state === "open" &&
      goalsByMember.get(candidate.key)?.size === 1 &&
      (!flowKeys || flowKeys.has(candidate.key)) &&
      matchesScope(candidate.thread, scope)
    );
  }
  const groupedThreadKeys = new Set<string>();
  const rows = [...groups].flatMap(([environmentId, projection]) => {
    const byKey = new Map(
      projection.groups.map((group) => [groupKey(environmentId, group.id), group]),
    );
    const memberKeys = new Map<Group["id"], Set<string>>();
    for (const group of projection.groups) {
      memberKeys.set(
        group.id,
        new Set(group.leadThread ? [scopedThreadKey(group.leadThread)] : []),
      );
    }
    for (const membership of projection.memberships) {
      if (membership.relation === "member") {
        memberKeys.get(membership.groupId)?.add(scopedThreadKey(membership.thread));
      }
    }
    const isActiveBranch = (goal: Group) => {
      const seen = new Set<GroupId>();
      let current: Group | undefined = goal;
      while (current && !seen.has(current.id)) {
        if (current.status !== null && current.status !== "active") return false;
        if (current.kind === "initiative") return true;
        seen.add(current.id);
        current =
          current.parentId === null
            ? undefined
            : byKey.get(groupKey(environmentId, current.parentId));
      }
      return false;
    };
    const descendants = new Map<Group["id"], Group[]>();
    for (const group of projection.groups) {
      const initiative = initiativeOf(group, byKey);
      if (!initiative) continue;
      const siblings = descendants.get(initiative.id) ?? [];
      siblings.push(group);
      descendants.set(initiative.id, siblings);
    }
    return projection.groups
      .filter((group) => group.kind === "initiative")
      .flatMap((initiative) => {
        const attached = descendants.get(initiative.id) ?? [];
        const keys = new Set(attached.flatMap((group) => [...(memberKeys.get(group.id) ?? [])]));
        const initiativeLeadKey = initiative.leadThread
          ? scopedThreadKey(initiative.leadThread)
          : null;
        const explicitKeys = new Set(keys);
        const includeHelpers = (members: Set<string>) => {
          const queue = [...members];
          for (const key of queue) {
            for (const child of childrenByParent.get(key) ?? []) {
              if (members.has(child) || explicitKeys.has(child)) continue;
              members.add(child);
              queue.push(child);
            }
          }
        };
        includeHelpers(keys);
        const inScope = new Map<string, WorkmapThreadInput>();
        for (const key of keys) {
          groupedThreadKeys.add(key);
          const thread = threadsByKey.get(key);
          if (thread && matchesScope(thread, scope)) {
            inScope.set(key, thread);
          }
        }
        if (scope && inScope.size === 0) return [];
        const assigned = new Set<string>();
        const goals = initiativeGoalTree(attached, initiative).map(({ goal, depth }) => {
          const lead =
            goal.leadThread ?? (isFinishedGoal(goal.status) ? null : initiative.leadThread);
          const leadKey = lead ? scopedThreadKey(lead) : null;
          const keys = new Set<string>();
          const directThreadKeys = memberKeys.get(goal.id) ?? new Set<string>();
          for (const key of directThreadKeys) keys.add(key);
          if (initiativeLeadKey) keys.delete(initiativeLeadKey);
          includeHelpers(keys);
          const allowCheckStarters = isActiveBranch(goal);
          return {
            goal,
            depth,
            leadKey,
            directThreadKeys,
            allowCheckStarters,
            offerCheckStarters:
              allowCheckStarters &&
              !goal.checks?.some((check) => !check.withdrawn) &&
              hasUnambiguousOpenLink(environmentId, goal),
            // A finished goal or initiative asks nothing more, whatever its questions say.
            requests:
              isFinishedGoal(initiative.status) || isFinishedGoal(goal.status)
                ? []
                : groupRequests(requests, environmentId, goal.id),
            threads: [...keys].flatMap((key) => {
              assigned.add(key);
              const thread = inScope.get(key);
              return thread &&
                (!flowKeys || flowKeys.has(key)) &&
                (showSettled || key === focusKey || thread.settledOverride !== "settled")
                ? [thread]
                : [];
            }),
          };
        });
        return [
          {
            key: groupKey(environmentId, initiative.id),
            initiative,
            environmentId,
            lead: initiativeLeadKey ? inScope.get(initiativeLeadKey) : undefined,
            goals,
            unassigned: [...inScope].flatMap(([key, thread]) =>
              assigned.has(key) ||
              key === initiativeLeadKey ||
              (!showSettled && key !== focusKey && thread.settledOverride === "settled")
                ? []
                : [thread],
            ),
          },
        ];
      });
  });
  return {
    rows: rows.sort((left, right) => compareGroups(left.initiative, right.initiative)),
    groupedThreadKeys,
  };
}

type LatestRun = NonNullable<WorkmapThreadInput["latestRun"]>;

export function hasLiveRunTiming(
  run: Pick<LatestRun, "startedAt" | "completedAt" | "status"> | null | undefined,
): boolean {
  return (
    run?.startedAt != null &&
    run.completedAt == null &&
    (run.status === "running" || run.status === "waiting")
  );
}

export function latestRunTimeline(
  threads: ReadonlyArray<
    Pick<WorkmapThreadInput, "id" | "environmentId"> & {
      latestRun?: Pick<LatestRun, "startedAt" | "completedAt" | "status"> | null;
    }
  >,
  now: number,
) {
  const intervals = threads.flatMap((thread) => {
    const run = thread.latestRun;
    if (run?.startedAt == null) return [];
    const offset = toServerClock(thread.environmentId, 0);
    const start = Date.parse(run.startedAt) - offset;
    const active = hasLiveRunTiming(run);
    const end = active ? Math.max(start, now) : Date.parse(run.completedAt ?? "") - offset;
    return Number.isFinite(start) && Number.isFinite(end) && end >= start
      ? [{ key: threadKeyOf(thread), start, end, active }]
      : [];
  });
  const origin = Math.min(...intervals.map(({ start }) => start));
  const span = Math.max(...intervals.map(({ end }) => end)) - origin;
  return new Map(
    intervals.map(({ key, start, end, active }) => [
      key,
      {
        offset: span > 0 ? ((start - origin) / span) * 100 : 0,
        width: span > 0 ? ((end - start) / span) * 100 : 0,
        durationMs: end - start,
        active,
      },
    ]),
  );
}
