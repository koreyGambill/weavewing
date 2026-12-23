import { threadBackgroundWorkHoldsCompletion } from "@weave/shared/orchestrationV2PendingBackgroundWork";
import type { GroupMembership } from "@weave/contracts";
import type { EnvironmentThreadShell } from "../state/models.ts";

/** The thread fields that say what a goal's assigned thread is doing now. */
export type AssignmentThread = Pick<EnvironmentThreadShell, "runtime" | "updatedAt"> &
  Partial<
    Pick<
      EnvironmentThreadShell,
      | "latestRun"
      | "blockedOnThreadWait"
      | "hasPendingApprovals"
      | "hasPendingUserInput"
      | "pendingSubagentRequest"
      | "pendingBackgroundTasks"
      | "lineage"
    >
  >;

/**
 * What one assigned thread is doing, read only from its live runtime and latest run. `unknown`
 * means its data is missing or comes from an environment that is not live. Past states name the
 * latest run's own outcome; `completed` says the run ended, never that the work succeeded.
 * `needs approval` and `needs input` are live but stopped on the user, so they never read running.
 */
export type AssignmentState =
  | "running"
  | "starting"
  | "queued"
  | "waiting"
  | "needs approval"
  | "needs input"
  | "idle"
  | "completed"
  | "interrupted"
  | "failed"
  | "cancelled"
  | "rolled back"
  | "unknown";

const LIVE: ReadonlySet<AssignmentState> = new Set([
  "running",
  "starting",
  "queued",
  "waiting",
  "needs approval",
  "needs input",
]);

const RUN_OUTCOMES: ReadonlySet<AssignmentState> = new Set([
  "completed",
  "interrupted",
  "failed",
  "cancelled",
  "rolled back",
]);

export function assignmentIsLive(state: AssignmentState) {
  return LIVE.has(state);
}

function runOutcome(status: string | undefined): AssignmentState | null {
  switch (status) {
    case "completed":
    case "interrupted":
    case "failed":
    case "cancelled":
      return status;
    case "rolled_back":
      return "rolled back";
    default:
      return null;
  }
}

export function assignmentState(shell: AssignmentThread | undefined): AssignmentState {
  if (!shell) return "unknown";
  // Side chats also report requests to a parent that may still be working independently.
  const parked = shell.runtime?.status === "idle" && threadBackgroundWorkHoldsCompletion(shell);
  const childRequest =
    parked || shell.blockedOnThreadWait || shell.runtime?.status === "waiting"
      ? shell.pendingSubagentRequest
      : null;
  if (shell.hasPendingApprovals || childRequest === "approval") return "needs approval";
  if (shell.hasPendingUserInput || childRequest === "user_input") return "needs input";
  const status = shell.runtime?.status;
  switch (status) {
    case "running":
      if (shell.blockedOnThreadWait) return "waiting";
      return shell.latestRun?.providerStartingLabel ? "starting" : "running";
    case "preparing":
    case "starting":
      return "starting";
    case "queued":
      return "queued";
    case "waiting":
      return "waiting";
    case undefined:
    case "idle":
      if (parked) return "waiting";
      return runOutcome(shell.latestRun?.status) ?? "idle";
    default:
      return runOutcome(status) ?? "unknown";
  }
}

/** An assignment's state in words: live and idle as they are, past states as the latest run's. */
export function assignmentStateLabel(state: AssignmentState) {
  if (assignmentIsLive(state) || state === "idle") return state;
  return state === "unknown" ? "state unknown" : `last run ${state}`;
}

/** When the assignment's current or latest run started or ended; null when nothing says. */
export function assignmentAt(shell: AssignmentThread | undefined, state: AssignmentState) {
  if (!shell || state === "unknown") return null;
  const run = shell.latestRun;
  if (assignmentIsLive(state))
    return (
      shell.runtime?.activityStartedAt ??
      run?.startedAt ??
      run?.requestedAt ??
      shell.runtime?.updatedAt ??
      null
    );
  return run?.completedAt ?? run?.startedAt ?? shell.runtime?.updatedAt ?? null;
}

const time = (at: string | null) => (at === null ? 0 : Date.parse(at));
const latestFirst = (a: string | null, b: string | null) => time(b) - time(a);

/**
 * A goal's linked threads with what each is doing, live ones first, then past ones newest first,
 * then those whose state is unknown. State reads only `live`, the thread's data from an environment
 * that is connected now; a cached copy from elsewhere reads unknown.
 */
export function goalAssignments<L extends { live: AssignmentThread | undefined }>(
  links: readonly L[],
) {
  const rank = (state: AssignmentState) =>
    assignmentIsLive(state) ? 0 : state === "unknown" ? 2 : 1;
  return links
    .map((link) => {
      const state = assignmentState(link.live);
      return { ...link, state, at: assignmentAt(link.live, state) };
    })
    .sort((a, b) => rank(a.state) - rank(b.state) || latestFirst(a.at, b.at));
}

/**
 * What a goal's helpers are doing, counted apart from the goal's recorded status. Only `member`
 * links count; a watching thread works on something else. `lastOutcome` is the newest finished
 * run's own status, which never sets the goal's status.
 */
export function goalRuntime(
  assignments: ReadonlyArray<{
    relation: GroupMembership["relation"];
    state: AssignmentState;
    at: string | null;
  }>,
) {
  const helpers = assignments.filter((link) => link.relation === "member");
  const count = (state: AssignmentState) => helpers.filter((link) => link.state === state).length;
  const latest = helpers.find((link) => RUN_OUTCOMES.has(link.state));
  const newest = helpers
    .filter((link) => link.at !== null)
    .sort((a, b) => latestFirst(a.at, b.at))[0];
  return {
    helpers: helpers.length,
    running: count("running"),
    starting: count("starting"),
    queued: count("queued"),
    waiting: count("waiting"),
    "needs approval": count("needs approval"),
    "needs input": count("needs input"),
    unknown: count("unknown"),
    lastOutcome: latest ? { state: latest.state, at: latest.at } : null,
    /** The newest helper time: when a live run started, or when a past run ended. */
    latestAt: newest?.at ?? null,
    latestLive: newest ? assignmentIsLive(newest.state) : false,
  };
}

export type GoalRuntime = ReturnType<typeof goalRuntime>;

/** The live helper counts in words, such as "1 running · 2 queued"; null when none is live. */
export function goalRuntimeLabel(runtime: GoalRuntime) {
  const parts = (
    ["needs approval", "needs input", "running", "starting", "queued", "waiting"] as const
  )
    .filter((state) => runtime[state] > 0)
    .map((state) => `${runtime[state]} ${state}`);
  return parts.length ? parts.join(" · ") : null;
}

/** The helper state in a sentence for tooltips and labels, never the goal's own status. */
export function goalRuntimeSentence(runtime: GoalRuntime) {
  const live = goalRuntimeLabel(runtime);
  if (live) return `Helpers: ${live}`;
  if (runtime.helpers === 0) return "No helper assigned";
  if (runtime.unknown > 0) return `Helpers: ${runtime.unknown} unknown, none known to be running`;
  return runtime.lastOutcome
    ? `No helper running · last run ${runtime.lastOutcome.state}`
    : "No helper running";
}

/** A goal's linked threads split by what is known of them: live, unknown, or finished. */
export function assignmentSections<A extends { state: AssignmentState }>(
  assignments: readonly A[],
) {
  return {
    live: assignments.filter((assignment) => assignmentIsLive(assignment.state)),
    unknown: assignments.filter((assignment) => assignment.state === "unknown"),
    past: assignments.filter(
      (assignment) => !assignmentIsLive(assignment.state) && assignment.state !== "unknown",
    ),
  };
}

/**
 * How pressing a goal is, lowest first: questions, a needs-you mark or a helper stopped on the
 * user, a helper running now,
 * another live helper, open with nothing running, paused or blocked, then finished.
 */
export function goalAttention(
  goal: { status: string | null },
  waitsOnYou: boolean,
  runtime: GoalRuntime,
) {
  if (goal.status === "done" || goal.status === "dropped") return 5;
  if (waitsOnYou || runtime["needs approval"] > 0 || runtime["needs input"] > 0) return 0;
  if (runtime.running > 0) return 1;
  if (goal.status === "paused" || goal.status === "blocked") return 4;
  if (goalRuntimeLabel(runtime)) return 2;
  return 3;
}

/**
 * Rows reordered so the most pressing goals come first while every subgoal stays under its
 * parent: siblings sort by the most pressing goal in their subtree, then its latest activity, then
 * their recorded order. Rows whose parent is not shown sort as roots.
 */
export function prioritizeGoalRows<
  R extends {
    goal: { id: string; parentId: string | null; order: number };
    attention: number;
    latest: { at: string } | null;
  },
>(rows: readonly R[]) {
  const ids = new Set(rows.map((row) => row.goal.id));
  const children = new Map<string | null, R[]>();
  for (const row of rows) {
    const parent =
      row.goal.parentId !== null && ids.has(row.goal.parentId) ? row.goal.parentId : null;
    children.set(parent, [...(children.get(parent) ?? []), row]);
  }
  const subtree = new Map<string, { attention: number; latestAt: string | null }>();
  // Rows come from a tree reached from its roots, so the recursion cannot cycle.
  const summarize = (row: R): { attention: number; latestAt: string | null } => {
    const cached = subtree.get(row.goal.id);
    if (cached) return cached;
    const best = { attention: row.attention, latestAt: row.latest?.at ?? null };
    for (const child of children.get(row.goal.id) ?? []) {
      const sub = summarize(child);
      best.attention = Math.min(best.attention, sub.attention);
      if (latestFirst(best.latestAt, sub.latestAt) > 0) best.latestAt = sub.latestAt;
    }
    subtree.set(row.goal.id, best);
    return best;
  };
  const ordered: R[] = [];
  const visit = (parent: string | null) => {
    const siblings = [...(children.get(parent) ?? [])].sort((a, b) => {
      const left = summarize(a);
      const right = summarize(b);
      return (
        left.attention - right.attention ||
        latestFirst(left.latestAt, right.latestAt) ||
        a.goal.order - b.goal.order
      );
    });
    for (const row of siblings) {
      ordered.push(row);
      visit(row.goal.id);
    }
  };
  visit(null);
  return ordered;
}
