import type { EnvironmentId, Group, GroupProjection } from "@weave/contracts";

import { scopedThreadKey } from "../environment/index.ts";
import type { EnvironmentThreadShell } from "../state/models.ts";
import { hasUnseenRunFailure } from "../state/threadSettled.ts";
import { threadWaitingAttention } from "../waitingAttention.ts";
import { goalWorkStatus, offlineAsk, threadFamily, threadIndex } from "./goalBrief.ts";
import type { GoalRequestScope } from "./goalRequests.ts";
import {
  assignmentIsLive,
  assignmentState,
  type AssignmentState,
  type AssignmentThread,
} from "./goalRuntime.ts";
import { goalFinished, goalLinkedThreads, initiativeGoals } from "./goals.ts";

/**
 * What a thread and the helpers under it are doing, counted together as an opened goal counts them.
 * `waiting` has a turn open with nothing running below it. `unknown` was at work when its computer
 * went out of reach. A thread at rest has no activity.
 */
export type ThreadActivity = "working" | "waiting" | "unknown";

const RUNNING: ReadonlySet<AssignmentState> = new Set(["running", "starting"]);
const PARKED: ReadonlySet<AssignmentState> = new Set(["queued", "waiting"]);

/** What a thread does by its own runtime, for a caller that holds no other thread. */
export function ownThreadActivity(thread: {
  readonly [K in keyof AssignmentThread]?: AssignmentThread[K] | undefined;
}): ThreadActivity | undefined {
  const state = assignmentState(thread as AssignmentThread);
  return RUNNING.has(state) ? "working" : PARKED.has(state) ? "waiting" : undefined;
}

/** The activity of each thread that has any, by thread key. */
export function threadActivities(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  live: ReadonlySet<EnvironmentId>,
): ReadonlyMap<string, ThreadActivity> {
  const index = threadIndex(threads);
  const activities = new Map<string, ThreadActivity>();
  for (const { environmentId, id } of threads) {
    const root = { environmentId, threadId: id };
    let activity: ThreadActivity | undefined;
    for (const [key, ref] of threadFamily(root, index)) {
      const state = assignmentState(index.shells.get(key) as AssignmentThread | undefined);
      if (!live.has(ref.environmentId)) {
        if (assignmentIsLive(state)) activity ??= "unknown";
      } else if (RUNNING.has(state)) {
        activity = "working";
        break;
      } else if (PARKED.has(state)) activity = "waiting";
    }
    if (activity !== undefined) activities.set(scopedThreadKey(root), activity);
  }
  return activities;
}

const ACTIVE_STATUSES: ReadonlySet<string> = new Set(["preparing", "working", "waiting"]);

/**
 * A thread's own status with its helpers counted in. What it asks of the user, or how it failed,
 * stays as it is.
 */
export function withThreadActivity<S extends string>(
  status: S,
  activity: ThreadActivity | undefined,
): S | "working" | "waiting" | "ready" {
  if (status !== "ready" && !ACTIVE_STATUSES.has(status)) return status;
  // A thread this client is still launching has a runtime no list of threads holds yet.
  if (status === "preparing" && (activity === "working" || activity === undefined)) return status;
  if (activity === "working") return "working";
  return activity === "waiting" ? "waiting" : "ready";
}

type NeedingThread = Partial<
  Pick<
    EnvironmentThreadShell,
    | "hasPendingApprovals"
    | "hasPendingUserInput"
    | "pendingSubagentRequest"
    | "waiting"
    | "waitingCounts"
    | "runtime"
    | "latestRun"
  >
> & { readonly lastVisitedAt?: string | null | undefined };

/**
 * Whether a thread waits on the user: a request, an open card, or a failure they have not seen.
 * Every surface asks this, whatever else the thread does meanwhile.
 */
export function threadNeedsUser(thread: NeedingThread, waitingCardsOn: boolean): boolean {
  if (thread.hasPendingApprovals || thread.hasPendingUserInput) return true;
  if (thread.pendingSubagentRequest != null) return true;
  if (threadWaitingAttention(thread, waitingCardsOn).total > 0) return true;
  if (waitingCardsOn && thread.waiting?.some((item) => item.state === "open" && !item.sent))
    return true;
  if (thread.runtime?.status !== "failed") return false;
  if (thread.runtime.lastErrorClass === "usage_limit") return true;
  const { latestRun, lastVisitedAt } = thread;
  return latestRun?.status !== "failed" || hasUnseenRunFailure({ latestRun, lastVisitedAt });
}

/** What an arc asks for, each thing once: goals by id, and threads no such goal speaks for by key. */
export interface ArcAttention {
  readonly needsYou: readonly string[];
  readonly blocked: readonly string[];
}

export const NO_ATTENTION: ArcAttention = { needsYou: [], blocked: [] };

/**
 * The one count of what needs the user, or is blocked, in an arc. A thread working on a goal that
 * needs the user is that goal's, so the two count once. A goal without a thread counts too.
 */
export function arcAttention(
  projection: GroupProjection,
  environmentId: EnvironmentId,
  arc: Group,
  threads: ReadonlyArray<EnvironmentThreadShell>,
  scope: GoalRequestScope,
): ArcAttention {
  if (goalFinished(arc.status)) return NO_ATTENTION;
  const index = threadIndex(threads);
  const needsYou: string[] = [];
  const blocked: string[] = [];
  const spokenFor = new Set<string>();
  for (const row of initiativeGoals(projection, environmentId, arc, threads, scope)) {
    const status = goalWorkStatus(row, { threads, live: scope.live });
    if (status === "blocked") blocked.push(row.goal.id);
    if (status !== "needs you") continue;
    needsYou.push(row.goal.id);
    for (const { link, relation } of row.assignments)
      if (relation === "member")
        for (const key of threadFamily(link.thread, index).keys()) spokenFor.add(key);
  }
  for (const ref of goalLinkedThreads(projection, arc)) {
    const key = scopedThreadKey(ref);
    const shell = index.shells.get(key) as EnvironmentThreadShell | undefined;
    if (shell === undefined || spokenFor.has(key)) continue;
    spokenFor.add(key);
    if (shell.archivedAt !== null || shell.settledOverride === "settled") continue;
    // What a computer out of reach last asked may be answered by now, also when a helper asked it.
    if (!scope.live.has(shell.environmentId)) continue;
    const asking =
      shell.pendingSubagentRequest != null &&
      offlineAsk(threadFamily(ref, index), index, scope.live)
        ? { ...shell, pendingSubagentRequest: null }
        : shell;
    if (threadNeedsUser(asking, scope.questionsOn.includes(shell.environmentId)))
      needsYou.push(key);
  }
  return needsYou.length + blocked.length === 0 ? NO_ATTENTION : { needsYou, blocked };
}
