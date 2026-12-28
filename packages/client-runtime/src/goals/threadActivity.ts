import {
  ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE,
  type EnvironmentId,
  type Group,
  type GroupProjection,
  type ScopedThreadRef,
} from "@weave/contracts";
import { arcStoppedAt } from "@weave/shared/goalStop";

import { scopedThreadKey } from "../environment/index.ts";
import type { EnvironmentThreadShell } from "../state/models.ts";
import { hasUnseenRunFailure } from "../state/threadSettled.ts";
import { HELD_BY_RESTART_TEXT, threadWaitingAttention } from "../waitingAttention.ts";
import {
  goalAsks,
  goalStops,
  goalWorkStatus,
  questionAsk,
  taskAsk,
  threadFamily,
  threadIndex,
  type GoalAsk,
} from "./goalBrief.ts";
import {
  goalRequest,
  goalRequestIndex,
  groupKey,
  groupRequests,
  type GoalRequestScope,
} from "./goalRequests.ts";
import {
  assignmentAt,
  assignmentIsLive,
  assignmentState,
  type AssignmentState,
  type AssignmentThread,
} from "./goalRuntime.ts";
import {
  goalLinkedThreads,
  initiativeGoals,
  initiativeGoalTree,
  sameThread,
  STOPPED_BY_YOU,
  type InitiativeGoalRow,
} from "./goals.ts";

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
    | "heldByRestart"
    | "runtime"
    | "latestRun"
  >
> & {
  readonly lastVisitedAt?: string | null | undefined;
  readonly source?: Pick<EnvironmentThreadShell["source"], "pendingRuntimeRequest">;
};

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
  return failedOnUser(thread);
}

function failedOnUser({
  runtime,
  latestRun,
  lastVisitedAt,
}: Pick<NeedingThread, "runtime" | "latestRun" | "lastVisitedAt">) {
  if (runtime?.status !== "failed") return false;
  if (runtime.lastErrorClass === "usage_limit") return true;
  return latestRun?.status !== "failed" || hasUnseenRunFailure({ latestRun, lastVisitedAt });
}

/** What an arc asks for, by id, each thing once: every question, and every goal that is blocked. */
export interface ArcAttention {
  readonly needsYou: readonly string[];
  readonly blocked: readonly string[];
  /** The user's stop that the arc still stands at, and how it reads. */
  readonly stop: ArcStop | null;
}

export interface ArcStop {
  readonly text: string;
  readonly at: string;
}

export interface ArcNeeds extends ArcAttention {
  /** What is asked for the arc itself or by its threads, which none of its goals shows. */
  readonly own: readonly GoalAsk[];
}

export const NO_ATTENTION: ArcAttention = { needsYou: [], blocked: [], stop: null };

/**
 * What threads ask for, each thing once: approvals, open questions and tasks, answers to read, and
 * a failure the user has not seen. A question about one of the `known` groups is left to it.
 */
export function threadAsks(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  context: { readonly threads: ReadonlyArray<EnvironmentThreadShell> } & GoalRequestScope,
  known: ReadonlySet<string> = new Set(),
): GoalAsk[] {
  const asks = goalStops(
    {
      assignments: threads.map((shell) => {
        const thread = { environmentId: shell.environmentId, threadId: shell.id };
        const state = assignmentState(shell);
        const link = { id: scopedThreadKey(thread), thread, createdAt: shell.createdAt };
        return {
          relation: "member",
          link,
          shell,
          live: shell,
          state,
          at: assignmentAt(shell, state),
        };
      }),
    },
    context,
  );
  for (const shell of threads) {
    // A message that never went out is one ask, though the failed setup before it is news as well.
    const setupFailed =
      shell.runtime?.lastErrorCode === ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE;
    if (failedOnUser(shell) && !(setupFailed && shell.heldByRestart !== undefined))
      asks.push(
        plainAsk(
          shell,
          "failed",
          shell.runtime?.lastErrorClass === "usage_limit"
            ? `${shell.title} hit a usage limit`
            : `${shell.title} stopped on an error`,
        ),
      );
    if (shell.heldByRestart !== undefined)
      asks.push(
        plainAsk(shell, "held", `${shell.title}: ${HELD_BY_RESTART_TEXT[shell.heldByRestart]}`),
      );
    asks.push(...waitingAsks(shell, context, known));
  }
  return asks;
}

function plainAsk(
  { environmentId, id: threadId }: EnvironmentThreadShell,
  id: string,
  text: string,
  at: string | null = null,
): GoalAsk {
  const thread = { environmentId, threadId };
  return {
    kind: "input",
    id: `${scopedThreadKey(thread)}:${id}`,
    text,
    at,
    thread,
    requestId: null,
  };
}

/** The open questions, tasks and answers that wait for the user in a thread. */
function waitingAsks(
  shell: EnvironmentThreadShell,
  { questionsOn }: Pick<GoalRequestScope, "questionsOn">,
  known: ReadonlySet<string>,
): GoalAsk[] {
  if (!questionsOn.includes(shell.environmentId)) return [];
  const open = (shell.waiting ?? []).filter((item) => item.state === "open" && !item.sent);
  // The list leaves out answers to read, and tasks past its cap.
  const { tasks, answers } = threadWaitingAttention(shell, true);
  const unlisted = tasks + answers - open.filter(({ kind }) => kind === "task").length;
  return [
    ...open.flatMap((item) => {
      if (item.kind === "task") return [taskAsk(shell, item)];
      // A tag names a group of the question's own computer.
      const about = item.targetGroupId && groupKey(shell.environmentId, item.targetGroupId);
      return about && known.has(about) ? [] : [questionAsk(goalRequest(shell, item))];
    }),
    ...Array.from({ length: Math.max(0, unlisted) }, (_, index) =>
      plainAsk(shell, `unlisted ${index}`, `${shell.title} has something for you`),
    ),
  ];
}

/** Every group of these computers, by `groupKey`, to tell which group a question is about. */
export function knownGroups(
  projections: ReadonlyMap<EnvironmentId, GroupProjection>,
): ReadonlySet<string> {
  return new Set(
    [...projections].flatMap(([environmentId, { groups }]) =>
      groups.map(({ id }) => groupKey(environmentId, id)),
    ),
  );
}

/** The user's stop of the arc's lead or of its helpers through it, while nobody in it has gone on. */
export function arcStop(
  projection: GroupProjection,
  environmentId: EnvironmentId,
  arc: Group,
  threads: ReadonlyArray<EnvironmentThreadShell>,
  live: ReadonlySet<EnvironmentId>,
): ArcStop | null {
  const { leadThread } = arc;
  // A shell from a computer out of reach says how it last was, not how it is.
  if (!leadThread || !live.has(leadThread.environmentId)) return null;
  const index = threadIndex(threads);
  const member = (thread: ScopedThreadRef) => {
    const shell = index.shells.get(scopedThreadKey(thread)) as EnvironmentThreadShell | undefined;
    if (!shell) return [];
    const status = assignmentState(shell);
    return [
      {
        helper: true,
        elsewhere: thread.environmentId !== environmentId,
        joinedAt: arc.createdAt,
        live: assignmentIsLive(status),
        endedAt: assignmentAt(shell, status),
        status,
        stoppedAt: shell.latestRunStoppedByUserAt ?? null,
      },
    ];
  };
  const [own] = member(leadThread);
  const leadShell = index.shells.get(scopedThreadKey(leadThread)) as EnvironmentThreadShell;
  // A lead that waits for its helpers has ended its turn, so the stop cut only them.
  const cutHelpersAt = leadShell?.latestRunHelpersStoppedByUserAt;
  const lead =
    own && cutHelpersAt ? { ...own, status: "interrupted", stoppedAt: cutHelpersAt } : own;
  if (!lead?.stoppedAt) return null;
  const others = new Map(
    [leadThread, ...goalLinkedThreads(projection, arc)].flatMap((ref) => [
      ...threadFamily(ref, index),
    ]),
  );
  const reports = [arc, ...initiativeGoalTree(projection.groups, arc).map(({ goal }) => goal)]
    .flatMap((group) => group.reportedAt ?? [])
    .sort((a, b) => Date.parse(b) - Date.parse(a));
  const reportedAt = reports[0];
  const at = arcStoppedAt(
    { status: arc.status, ...(reportedAt === undefined ? {} : { reportedAt }) },
    lead,
    [...others.values()].filter((ref) => !sameThread(ref, leadThread)).flatMap(member),
  );
  return at === null ? null : { text: STOPPED_BY_YOU, at };
}

/**
 * What needs the user, or is blocked, in an arc. Every surface counts it here, so an arc has one
 * number everywhere: each question, approval and failed thread is one, wherever in the arc it is,
 * and a goal marked as needing the user is one when nothing in it says why. Closing an arc answers
 * nothing, so a closed one counts the same.
 */
export function arcNeeds(
  projection: GroupProjection,
  environmentId: EnvironmentId,
  arc: Group,
  rows: ReadonlyArray<InitiativeGoalRow>,
  threads: ReadonlyArray<EnvironmentThreadShell>,
  scope: GoalRequestScope,
  known: ReadonlySet<string>,
): ArcNeeds {
  const context = { threads, live: scope.live, questionsOn: scope.questionsOn };
  const ofGoals = new Set<string>();
  const asking = new Set<string>();
  const marked: InitiativeGoalRow[] = [];
  const blocked: string[] = [];
  for (const row of rows) {
    const asks = goalAsks(row, context);
    for (const { id } of asks) ofGoals.add(id);
    const status = goalWorkStatus(row, context);
    if (status === "blocked") blocked.push(row.goal.id);
    else if (status === "needs you" && asks.length === 0) marked.push(row);
  }
  const index = threadIndex(threads);
  const links = goalLinkedThreads(projection, arc);
  const shellsOf = (keys: Iterable<string>) =>
    [...new Set(keys)].flatMap((key) => {
      const shell = index.shells.get(key) as EnvironmentThreadShell | undefined;
      return shell === undefined ||
        shell.archivedAt !== null ||
        shell.settledOverride === "settled" ||
        // What a computer out of reach last asked may be answered by now.
        !scope.live.has(shell.environmentId)
        ? []
        : [shell];
    });
  const linked = shellsOf(links.map(scopedThreadKey));
  // A helper's failure is its parent's to handle, but what it asks waits for the user.
  const helpers = shellsOf(links.flatMap((ref) => [...threadFamily(ref, index).keys()]));
  const own = new Map<string, GoalAsk>();
  const loose = [
    ...groupRequests(goalRequestIndex(threads, scope), environmentId, arc.id).map(questionAsk),
    ...threadAsks(linked, context, known),
    ...helpers.flatMap((shell) => waitingAsks(shell, context, known)),
  ];
  for (const ask of loose) {
    asking.add(scopedThreadKey(ask.thread));
    if (!ofGoals.has(ask.id)) own.set(ask.id, ask);
  }
  // What a marked goal's thread asks is why it is marked, so the two are one.
  const unexplained = marked.filter(
    ({ assignments }) =>
      !assignments.some(
        ({ link, relation }) =>
          relation === "member" &&
          [...threadFamily(link.thread, index).keys()].some((key) => asking.has(key)),
      ),
  );
  return {
    needsYou: [...ofGoals, ...own.keys(), ...unexplained.map(({ goal }) => goal.id)],
    blocked,
    own: [...own.values()],
    stop: arcStop(projection, environmentId, arc, threads, scope.live),
  };
}

export function arcAttention(
  projection: GroupProjection,
  environmentId: EnvironmentId,
  arc: Group,
  threads: ReadonlyArray<EnvironmentThreadShell>,
  scope: GoalRequestScope,
  known: ReadonlySet<string>,
): ArcAttention {
  const rows = initiativeGoals(projection, environmentId, arc, threads, scope);
  const { needsYou, blocked, stop } = arcNeeds(
    projection,
    environmentId,
    arc,
    rows,
    threads,
    scope,
    known,
  );
  return needsYou.length + blocked.length === 0 && stop === null
    ? NO_ATTENTION
    : { needsYou, blocked, stop };
}
