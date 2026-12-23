import type {
  EnvironmentId,
  GoalCheck,
  GoalCheckTestReport,
  Group,
  GroupHistoryPage,
  ScopedThreadRef,
  ThreadQuestion,
} from "@weave/contracts";
import * as DateTime from "effect/DateTime";
import { scopedThreadKey } from "../environment/index.ts";
import type { EnvironmentThreadShell } from "../state/models.ts";
import type { GoalRequest } from "./goalRequests.ts";
import { assignmentIsLive, assignmentStateLabel, type AssignmentState } from "./goalRuntime.ts";
import { goalFinished, goalReason, goalStale, type InitiativeGoalRow } from "./goals.ts";

/** An opened goal's one status, from what it needs, its record and its threads. */
export type GoalBriefStatus =
  | "working"
  | "needs you"
  | "blocked"
  | "paused"
  | "open"
  | "done"
  | "dropped";

export const GOAL_BRIEF_STATUS_LABEL: Record<GoalBriefStatus, string> = {
  working: "Working",
  "needs you": "Needs you",
  blocked: "Blocked",
  paused: "Paused",
  open: "Open",
  done: "Done",
  dropped: "Dropped",
};

export type GoalAsk =
  | {
      readonly kind: "question";
      readonly id: string;
      readonly text: string;
      readonly at: string | null;
      readonly thread: ScopedThreadRef;
      readonly request: GoalRequest;
    }
  | {
      readonly kind: "approval" | "input";
      readonly id: string;
      readonly text: string;
      readonly at: string | null;
      readonly thread: ScopedThreadRef;
      /** The waiting request itself; null when only its kind is known. */
      readonly requestId: string | null;
    };

/** What pressing an ask does, as its button says it. */
export const GOAL_ASK_ACTION: Record<GoalAsk["kind"], string> = {
  question: "Answer",
  approval: "Review",
  input: "Reply",
};

export interface GoalStep {
  readonly id: string;
  readonly at: string;
  readonly text: string;
  readonly tone: "passed" | "failed" | "waived" | "part" | "plain";
  /** The check itself, or the one that landed a part. */
  readonly proof: GoalCheck | null;
}

/** What a thread's shell says about who started it and what it asks. */
export type GoalBriefThread = Pick<
  EnvironmentThreadShell,
  | "environmentId"
  | "id"
  | "title"
  | "lineage"
  | "delegatedFrom"
  | "hasPendingApprovals"
  | "hasPendingUserInput"
> & {
  readonly source?: Pick<EnvironmentThreadShell["source"], "pendingRuntimeRequest"> | undefined;
};

type Assignment = Pick<InitiativeGoalRow["assignments"][number], "relation" | "state" | "at"> & {
  readonly link: { readonly id: string; readonly thread: ScopedThreadRef };
  readonly shell: { readonly title: string } | undefined;
  readonly live?:
    | Partial<Pick<EnvironmentThreadShell, "latestRun" | "pendingSubagentRequest">>
    | undefined;
};

export type GoalBriefRow = Pick<
  InitiativeGoalRow,
  "goal" | "status" | "requests" | "subgoals" | "unavailable" | "unreadable" | "activityAt"
> & { readonly assignments: ReadonlyArray<Assignment> };

export interface GoalBriefContext {
  readonly now: number;
  /** Every thread this client knows, to find the helpers of the goal's threads. */
  readonly threads: ReadonlyArray<GoalBriefThread>;
  /** Connected environments; a cached thread from another one asks nothing now. */
  readonly live: ReadonlySet<EnvironmentId>;
}

/** A note younger than this needs no age beside it. */
const GOAL_NOTE_AGE_SHOWN_MS = 60 * 60 * 1000;
/** A first sentence shorter than this, such as "Done.", brings the next one along. */
const SHORT_SENTENCE = 24;
const CHECK_ORDER: ReadonlyArray<GoalCheck["status"]> = [
  "failed",
  "running",
  "pending",
  "passed",
  "waived",
  "skipped",
];

/** The start of a goal's note that can stand alone: its first sentence, past headings and labels. */
export function goalNoteLead(notes: string) {
  const lines = notes
    .split("\n")
    .map((line) => ({
      heading: /^\s*#+\s/.test(line) || /:\s*$/.test(line),
      text: line.replace(/^\s*(?:#+|[-*+]|\d+[.)])\s+/, "").trim(),
    }))
    .filter(({ text }) => text !== "");
  const line = (lines.find(({ heading }) => !heading) ?? lines[0])?.text ?? "";
  // A lowercase letter after the stop means an abbreviation, such as "e.g. this".
  for (const stop of line.matchAll(/[.!?]["')\]]*(?=\s+[^\sa-z])/g)) {
    const end = stop.index + stop[0].length;
    if (end >= SHORT_SENTENCE) return line.slice(0, end);
  }
  return line;
}

const currentChecks = (goal: Pick<Group, "checks">) =>
  (goal.checks ?? []).filter((check) => !check.withdrawn);

const time = (at: string | null) => (at === null ? 0 : Date.parse(at));

interface ThreadIndex {
  readonly shells: ReadonlyMap<string, GoalBriefThread>;
  readonly helpers: ReadonlyMap<string, readonly ScopedThreadRef[]>;
}
const threadIndexes = new WeakMap<ReadonlyArray<GoalBriefThread>, ThreadIndex>();

/** Threads by key, and under each the subagents, side chats and linked tasks it started. */
function threadIndex(threads: ReadonlyArray<GoalBriefThread>): ThreadIndex {
  const cached = threadIndexes.get(threads);
  if (cached) return cached;
  const shells = new Map<string, GoalBriefThread>();
  const helpers = new Map<string, ScopedThreadRef[]>();
  for (const shell of threads) {
    const { environmentId, id, lineage, delegatedFrom } = shell;
    const ref = { environmentId, threadId: id };
    shells.set(scopedThreadKey(ref), shell);
    const local =
      lineage.parentThreadId !== null &&
      (lineage.relationshipToParent === "subagent" || lineage.sideChat === true)
        ? { environmentId, threadId: lineage.parentThreadId }
        : null;
    const parent = delegatedFrom ?? local;
    if (parent === null) continue;
    const key = scopedThreadKey(parent);
    helpers.set(key, [...(helpers.get(key) ?? []), ref]);
  }
  const index = { shells, helpers };
  threadIndexes.set(threads, index);
  return index;
}

/** A thread with every helper under it, by thread key. */
function threadFamily(root: ScopedThreadRef, { helpers }: ThreadIndex) {
  const family = new Map([[scopedThreadKey(root), root]]);
  for (const key of family.keys())
    for (const helper of helpers.get(key) ?? []) family.set(scopedThreadKey(helper), helper);
  return family;
}

/**
 * What the goal's threads and the helpers under them stop on the user for, each thread once. A
 * coordinating thread answers a subagent's ordinary question itself, so of those only a card meant
 * for the user counts.
 */
function goalStops(
  { assignments }: Pick<GoalBriefRow, "assignments">,
  { threads, live }: Pick<GoalBriefContext, "threads" | "live">,
): GoalAsk[] {
  const index = threadIndex(threads);
  const stops = new Map<string, Extract<GoalAsk, { kind: "approval" | "input" }>>();
  const members = assignments.filter(({ relation }) => relation === "member");
  const memberKeys = new Set(members.map(({ link }) => scopedThreadKey(link.thread)));
  for (const member of members) {
    const family = threadFamily(member.link.thread, index);
    for (const [key, thread] of family) {
      const shell = index.shells.get(key);
      if (!shell || !live.has(thread.environmentId)) continue;
      const request = shell.source?.pendingRuntimeRequest;
      const kind = shell.hasPendingApprovals
        ? "approval"
        : shell.hasPendingUserInput &&
            (memberKeys.has(key) || shell.lineage.sideChat === true || request?.userOnly === true)
          ? "input"
          : null;
      if (kind !== null)
        stops.set(key, {
          kind,
          id: `${key}:${kind}`,
          text: `${shell.title} wants your ${kind}`,
          at: request ? DateTime.formatIso(request.createdAt) : null,
          thread,
          requestId: request?.id ?? null,
        });
    }
    // A helper this client has not loaded is known only by the kind of request it passes up.
    const kind =
      member.state === "needs approval" || member.live?.pendingSubagentRequest === "approval"
        ? "approval"
        : member.state === "needs input"
          ? "input"
          : null;
    if (kind === null || [...family.keys()].some((key) => stops.get(key)?.kind === kind)) continue;
    const key = scopedThreadKey(member.link.thread);
    stops.set(`${key}:helper`, {
      kind,
      id: `${key}:helper:${kind}`,
      text: `A helper of ${member.shell?.title ?? "a thread"} wants your ${kind}`,
      at: member.at,
      thread: member.link.thread,
      requestId: null,
    });
  }
  const oldest = (kind: GoalAsk["kind"]) =>
    [...stops.values()]
      .filter((stop) => stop.kind === kind)
      .sort((a, b) => time(a.at) - time(b.at));
  // An approval holds up work that is running now, so it comes first.
  return [...oldest("approval"), ...oldest("input")];
}

function goalAsks(
  row: Pick<GoalBriefRow, "goal" | "assignments" | "requests">,
  context: Pick<GoalBriefContext, "threads" | "live">,
): GoalAsk[] {
  if (goalFinished(row.goal.status)) return [];
  // A question whose thread has stopped on it comes first, then the newest.
  const questions = [...row.requests].sort(
    (a, b) => Number(b.blocking) - Number(a.blocking) || time(b.since) - time(a.since),
  );
  return [
    ...goalStops(row, context),
    ...questions.map((request): GoalAsk => ({
      kind: "question",
      id: request.id,
      text: request.title,
      at: request.since,
      thread: request.thread,
      request,
    })),
  ];
}

/** Everything several goals ask of the user, each once, for a count that matches their lists. */
export function goalsAsks(
  rows: ReadonlyArray<Pick<GoalBriefRow, "goal" | "assignments" | "requests">>,
  context: Pick<GoalBriefContext, "threads" | "live">,
): readonly GoalAsk[] {
  return [
    ...new Map(rows.flatMap((row) => goalAsks(row, context)).map((ask) => [ask.id, ask])).values(),
  ];
}

/** Asks an opened goal lists before the rest is asked for. No approval is ever left out. */
export function goalLeadingAsks(asks: readonly GoalAsk[]) {
  const approvals = asks.filter(({ kind }) => kind === "approval").length;
  return asks.slice(0, Math.max(approvals, 2));
}

/** Names what a fold hides, such as "2 more questions"; null when it hides nothing. */
export function goalHiddenAsksLabel(asks: readonly GoalAsk[]) {
  const hidden = asks.slice(goalLeadingAsks(asks).length);
  if (hidden.length === 0) return null;
  const noun = hidden.every(({ kind }) => kind === "question") ? "question" : "request";
  return `${hidden.length} more ${noun}${hidden.length === 1 ? "" : "s"}`;
}

const FAILED_STATES: ReadonlySet<AssignmentState> = new Set(["failed", "interrupted", "cancelled"]);

/** When a thread's latest work outdates a note: once it started, or failed after the note. */
function outdatesAt({ state, at, live }: Assignment) {
  if (state === "unknown" || state === "idle") return null;
  if (assignmentIsLive(state) || FAILED_STATES.has(state)) return at;
  // A run that wrote the note ends after it, so a run that finished counts from its start.
  return live?.latestRun?.startedAt ?? at;
}

/**
 * What an opened goal says before anything else: what is happening, what it needs from the user and
 * what proves it. It reads only the goal's record and its threads' live state, and leaves a gap
 * muted rather than guessing: `now.quiet` marks a line that only says nothing is known.
 */
export function goalBrief(row: GoalBriefRow, context: GoalBriefContext) {
  const { goal } = row;
  const closed = goal.status === "done" || goal.status === "dropped";
  const members = row.assignments.filter(({ relation }) => relation === "member");
  const asks = goalAsks(row, context);
  const live = closed
    ? []
    : members.filter(
        ({ state }) =>
          assignmentIsLive(state) && state !== "needs approval" && state !== "needs input",
      );
  const threads = [
    ...live.filter(({ state }) => state === "running" || state === "starting"),
    ...live.filter(({ state }) => state !== "running" && state !== "starting"),
  ];
  const working = threads[0]?.state === "running" || threads[0]?.state === "starting";
  const recorded = goal.status;
  const status: GoalBriefStatus =
    recorded === "done" || recorded === "dropped"
      ? recorded
      : asks.length > 0 || row.status.kind === "marked"
        ? "needs you"
        : recorded === "blocked" || recorded === "paused"
          ? recorded
          : working
            ? "working"
            : "open";

  const lead = goalNoteLead(goal.notes);
  const notedAt = goal.notesEditedAt;
  const halted = goalReason(goal);
  const stopped = recorded === "blocked" || recorded === "paused";
  const later = members.filter((member) => {
    const at = outdatesAt(member);
    return at !== null && (lead === "" || notedAt === null || Date.parse(at) > Date.parse(notedAt));
  });
  // Work that ended since the note, a failure ahead of anything newer that went well.
  const ended = later
    .filter(({ state }) => !assignmentIsLive(state))
    .sort(
      (a, b) =>
        Number(FAILED_STATES.has(b.state)) - Number(FAILED_STATES.has(a.state)) ||
        time(b.at) - time(a.at),
    )[0];
  const haltedAfter =
    stopped && ended !== undefined && time(goal.statusChangedAt) >= time(ended.at);
  const ran =
    closed || ended === undefined || haltedAfter
      ? null
      : {
          title: ended.shell?.title ?? "A thread",
          state: ended.state,
          failed: FAILED_STATES.has(ended.state),
          label: assignmentStateLabel(ended.state).replace(/^last run /, ""),
          at: ended.at,
          thread: ended.link.thread,
        };
  const line = (text: string, at: string | null = null, quiet = false) => ({ text, at, quiet });
  const current = closed
    ? line(recorded === "done" ? "Finished" : "Dropped", goal.statusChangedAt)
    : stopped
      ? line(
          halted
            ? `${halted.label}: ${halted.reason}`
            : recorded === "blocked"
              ? "Blocked"
              : "Paused",
          goal.statusChangedAt,
        )
      : threads.length > 0
        ? null
        : asks.some(({ kind }) => kind !== "question")
          ? line("Waiting on you")
          : line(
              members.some(({ state }) => state === "unknown")
                ? "Can't tell whether a thread is running"
                : lead === "" && ran === null
                  ? "Nothing is running, and there is no note yet"
                  : "Nothing is running",
              null,
              true,
            );
  const age = notedAt === null ? 0 : context.now - Date.parse(notedAt);
  const overtaken = later.length > 0 || goalStale(goal, row.activityAt, context.now);
  // With nothing running, no note describes now, so it always reads as the last one with its age.
  const last =
    overtaken ||
    (closed
      ? time(goal.statusChangedAt) - time(notedAt) >= GOAL_NOTE_AGE_SHOWN_MS
      : threads.length === 0);
  const note =
    lead === ""
      ? null
      : {
          text: lead,
          at: last || age >= GOAL_NOTE_AGE_SHOWN_MS ? notedAt : null,
          last,
          overtaken,
          /** The note says more than its first sentence. */
          partial: goal.notes.trim() !== lead,
        };

  const all = currentChecks(goal);
  const checks = all.sort(
    (a, b) =>
      CHECK_ORDER.indexOf(a.status) - CHECK_ORDER.indexOf(b.status) ||
      Date.parse(b.recordedAt) - Date.parse(a.recordedAt),
  );
  const passed = checks.filter((check) => check.status === "passed").length;
  const failed = checks.filter((check) => check.status === "failed").length;
  // A waived or skipped check no longer has to pass, so it leaves the count.
  const required = checks.filter(
    (check) => check.status !== "waived" && check.status !== "skipped",
  ).length;
  const parts = row.subgoals.filter((part) => part.status !== "dropped");

  return {
    status,
    closed,
    /** A thread runs for this goal now, so a check in progress may be moving. */
    active: working,
    /** The recorded state or the gap; null when the note and threads say what is happening. */
    now: current,
    /** Work that ended since the note was written, a failure first. */
    ran,
    /**
     * The note's first sentence. `last` marks one that does not describe work under way, and
     * `overtaken` one that later work or time has left behind.
     */
    note,
    threads,
    asks,
    /** Marked as needing the user, with nothing that says what for. */
    unexplained: row.status.kind === "marked" && asks.length === 0,
    /** Some questions cannot be read, so an empty list is not a promise. */
    unsure: !closed && (row.unavailable.length > 0 || row.unreadable !== null),
    /** Most pressing first: failed, running and pending ahead of what already passed. */
    checks,
    passed,
    failed,
    required,
    mixed: checksDiffer(checks),
    parts: { done: parts.filter((part) => part.status === "done").length, total: parts.length },
    /** Nothing at all is recorded, which one line says better than three. */
    blank:
      !closed &&
      lead === "" &&
      threads.length === 0 &&
      members.length === 0 &&
      recorded !== "blocked" &&
      recorded !== "paused" &&
      row.status.kind === "open" &&
      row.unavailable.length === 0 &&
      row.unreadable === null &&
      checks.length === 0 &&
      parts.length === 0,
  };
}

export type GoalBrief = ReturnType<typeof goalBrief>;

/** Compares two commits; anything that is not one, or a shared prefix, stays unknown. */
export function compareTestRevision(tested: string | undefined, current: string | undefined) {
  const commit = /^[a-f0-9]{7,64}$/i;
  if (!tested || !current || !commit.test(tested) || !commit.test(current)) return "unknown";
  const a = tested.toLowerCase();
  const b = current.toLowerCase();
  if (a === b) return "same";
  if (a.startsWith(b) || b.startsWith(a)) return "unknown";
  return "different";
}

export function testReportForVersion(version: number, report: GoalCheckTestReport | undefined) {
  return report?.attachmentVersion === version ? report : undefined;
}

/** The commit a check's attached report ran on, when that is not the one the check names. */
export function goalTestedElsewhere({ revision, testReport, version }: GoalCheck) {
  const tested = testReportForVersion(version, testReport)?.testedRevision;
  return compareTestRevision(tested, revision) === "different" ? tested! : null;
}

/** A commit as its first seven characters; any other revision as written. */
export function goalRevisionLabel(revision: string) {
  return /^[a-f0-9]{7,64}$/i.test(revision) ? revision.slice(0, 7) : revision;
}

/** Whether the checks that passed speak about more than one version of the work. */
function checksDiffer(checks: readonly GoalCheck[]) {
  const passed = checks.filter(({ status }) => status === "passed");
  const revisions = passed.flatMap(({ revision }) => (revision === undefined ? [] : [revision]));
  return (
    passed.some((check) => goalTestedElsewhere(check) !== null) ||
    revisions.some((a, index) =>
      revisions.slice(index + 1).some((b) => compareTestRevision(a, b) === "different"),
    )
  );
}

/** How far the proof is, in words. */
export function goalProofLabel(
  { required, passed, checks, parts, closed, mixed }: GoalBrief,
  goal: Pick<Group, "sourceCheckSnapshots">,
) {
  const counted =
    checks.length === 0
      ? closed
        ? "Finished without checks"
        : goal.sourceCheckSnapshots?.length
          ? "No local checks yet"
          : "No checks yet"
      : required === 0
        ? "No check left to pass"
        : passed < required
          ? `${passed} of ${required} checks passed`
          : required === 1
            ? "1 check passed"
            : `${mixed ? "" : "All "}${required} checks passed`;
  const versions = mixed ? `${counted}, on different versions` : counted;
  return parts.total > 0 ? `${versions} · ${parts.done} of ${parts.total} parts done` : versions;
}

/**
 * The checks an opened goal lists before the rest is asked for: what is still unproven on open
 * work, what proved it on finished work.
 */
export function goalLeadingChecks({ checks, closed }: GoalBrief) {
  return closed
    ? checks.slice(0, 5)
    : checks
        .filter(({ status }) => status === "failed" || status === "running" || status === "pending")
        .slice(0, 3);
}

/** Why a check stands as it does. A passed one speaks for itself unless `full`. */
export function goalCheckDetail(check: GoalCheck, full: boolean) {
  const detail = check.reason ?? check.attemptReason ?? check.summary ?? null;
  if (full || detail === null) return detail;
  return check.status === "passed" ? null : goalNoteLead(detail);
}

type HistoryEntry = Pick<
  GroupHistoryPage["entries"][number],
  "sequence" | "occurredAt" | "changes"
>;

/** A status change in words, with its reason; null for one that says nothing happened. */
function statusStep(
  before: Pick<Group, "status"> | null,
  after: Pick<Group, "status" | "statusReason">,
) {
  const halted = goalReason(after);
  if (halted) return `${halted.label}: ${halted.reason}`;
  switch (after.status) {
    case "blocked":
      return "Blocked";
    case "paused":
      return "Paused";
    case "done":
      return "Finished";
    case "dropped":
      return "Dropped";
    case "needs_you":
      return "Marked as needing you";
    default:
      if (goalFinished(before?.status ?? null)) return "Reopened";
      return before?.status === "blocked" || before?.status === "paused" ? "Resumed" : null;
  }
}

/** A goal's status changes from its arc's history, which other goals' changes share. */
function historySteps(goalId: Group["id"], entries: ReadonlyArray<HistoryEntry>): GoalStep[] {
  return entries.flatMap(({ sequence, occurredAt, changes }) =>
    changes.flatMap((change): GoalStep[] => {
      if (change.entity !== "group" || change.after?.id !== goalId || !change.before) return [];
      const { before, after } = change;
      if (before.status === after.status && before.statusReason === after.statusReason) return [];
      const text = statusStep(before, after);
      return text === null
        ? []
        : [{ id: `${goalId}:${sequence}`, at: occurredAt, text, tone: "plain", proof: null }];
    }),
  );
}

/**
 * What has happened on a goal, newest first: its status changes with their reasons, finished
 * checks and finished parts. It leaves out what still waits, which shows above it. Without
 * `history` only the latest status change is known.
 */
export function goalTimeline(
  { goal, subgoals }: Pick<GoalBriefRow, "goal" | "subgoals">,
  history: ReadonlyArray<HistoryEntry> = [],
) {
  const steps: GoalStep[] = [
    { id: goal.id, at: goal.createdAt, text: "Added", tone: "plain", proof: null },
    ...historySteps(goal.id, history),
  ];
  const current = statusStep(null, goal);
  if (
    current !== null &&
    goal.statusChangedAt &&
    !steps.some(({ at, text }) => at === goal.statusChangedAt && text === current)
  )
    steps.push({
      id: `${goal.id}:status`,
      at: goal.statusChangedAt,
      text: current,
      tone: "plain",
      proof: null,
    });
  for (const check of currentChecks(goal)) {
    if (check.status === "pending" || check.status === "running") continue;
    steps.push({
      id: check.id,
      at: check.recordedAt,
      text: check.title,
      tone: check.status === "skipped" ? "waived" : check.status,
      proof: check,
    });
  }
  for (const part of subgoals) {
    if ((part.status !== "done" && part.status !== "dropped") || !part.statusChangedAt) continue;
    steps.push({
      id: part.id,
      at: part.statusChangedAt,
      text: `${part.name} · part ${part.status}`,
      tone: part.status === "done" ? "part" : "plain",
      proof:
        currentChecks(part).find(
          (check) => check.kind === "landing" && check.status === "passed",
        ) ?? null,
    });
  }
  // Added comes first in the list, so a stable sort keeps it last among equal times once reversed.
  return steps.reverse().sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

/**
 * An ask's full text and the answer its agent suggests, from the asking thread's questions. The
 * goal's own list cuts a question to its first words, which show until the questions arrive.
 */
export function goalAskDetail(
  ask: GoalAsk,
  questions: ReadonlyArray<ThreadQuestion> | undefined,
): { readonly text: string; readonly suggestion: string | null } {
  const question =
    ask.kind === "question"
      ? questions?.find(({ id }) => id === ask.request.questionId)
      : undefined;
  if (!question) return { text: ask.text, suggestion: null };
  const suggested = question.options
    .filter(({ id }) => question.recommendedOptionIds.includes(id))
    .map(({ label }) => label);
  return { text: question.prompt, suggestion: suggested.length ? suggested.join(", ") : null };
}

/** Longer questions show their start until the rest is asked for. */
const EXCERPT_LENGTH = 220;

/** The start of a long question, cut at a word, or null when it is short enough to show whole. */
export function goalAskExcerpt(text: string) {
  if (text.length <= EXCERPT_LENGTH) return null;
  const start = text.slice(0, EXCERPT_LENGTH);
  return `${start.slice(0, Math.max(start.lastIndexOf(" "), EXCERPT_LENGTH / 2)).trimEnd()}…`;
}
