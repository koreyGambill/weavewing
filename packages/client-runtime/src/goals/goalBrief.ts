import type { GoalCheck, Group, ScopedThreadRef, ThreadQuestion } from "@weave/contracts";
import type { GoalRequest } from "./goalRequests.ts";
import { assignmentIsLive } from "./goalRuntime.ts";
import { goalReason, goalStale, type InitiativeGoalRow } from "./goals.ts";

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

type Assignment = Pick<InitiativeGoalRow["assignments"][number], "relation" | "state" | "at"> & {
  readonly link: { readonly id: string; readonly thread: ScopedThreadRef };
  readonly shell: { readonly title: string } | undefined;
};

export type GoalBriefRow = Pick<
  InitiativeGoalRow,
  "goal" | "status" | "requests" | "subgoals" | "unavailable" | "unreadable" | "activityAt"
> & { readonly assignments: ReadonlyArray<Assignment> };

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

function goalAsks({ requests, assignments }: GoalBriefRow, closed: boolean): GoalAsk[] {
  // An approval holds up a thread that is running now, so it comes before the questions.
  const stopped = closed
    ? []
    : assignments.flatMap((assignment): GoalAsk[] => {
        const { relation, state, link, shell, at } = assignment;
        if (relation !== "member" || (state !== "needs approval" && state !== "needs input"))
          return [];
        const approval = state === "needs approval";
        return [
          {
            kind: approval ? "approval" : "input",
            id: link.id,
            text: `${shell?.title ?? "A thread"} ${approval ? "wants your approval" : "wants your input"}`,
            at,
            thread: link.thread,
          },
        ];
      });
  return [
    ...stopped,
    ...requests.map((request): GoalAsk => ({
      kind: "question",
      id: request.id,
      text: request.title,
      at: request.since,
      thread: request.thread,
      request,
    })),
  ];
}

/**
 * What an opened goal says before anything else: what is happening, what it needs from the user and
 * what proves it. It reads only the goal's record and its threads' live state, and leaves a gap
 * muted rather than guessing: `now.quiet` marks a line that only says nothing is known.
 */
export function goalBrief(row: GoalBriefRow, now: number) {
  const { goal } = row;
  const closed = goal.status === "done" || goal.status === "dropped";
  const members = row.assignments.filter(({ relation }) => relation === "member");
  const asks = goalAsks(row, closed);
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

  const note = goalNoteLead(goal.notes);
  const notedAt = goal.notesEditedAt;
  const runAt = threads[0]?.at ?? null;
  // A note from before the current run describes other work, so the running thread speaks first.
  const outrun =
    threads.length > 0 &&
    (notedAt === null || (runAt !== null && Date.parse(notedAt) < Date.parse(runAt)));
  const old = notedAt !== null && now - Date.parse(notedAt) >= GOAL_NOTE_AGE_SHOWN_MS;
  const line = (text: string, at: string | null = null, quiet = false) => ({ text, at, quiet });
  const halted = goalReason(goal);
  const current = closed
    ? line(note || (recorded === "done" ? "Finished" : "Dropped"), goal.statusChangedAt)
    : recorded === "blocked" || recorded === "paused"
      ? line(
          halted
            ? `${halted.label}: ${halted.reason}`
            : recorded === "blocked"
              ? "Blocked"
              : "Paused",
          goal.statusChangedAt,
        )
      : note && !outrun
        ? line(note, old ? notedAt : null, goalStale(goal, row.activityAt, now))
        : threads.length > 0
          ? null
          : asks.some(({ kind }) => kind !== "question")
            ? line("Waiting on you")
            : line(
                members.some(({ state }) => state === "unknown")
                  ? "Can't tell whether a thread is running"
                  : members.length > 0
                    ? "Nothing running, and no note yet"
                    : "No note yet",
                null,
                true,
              );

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
    /** Null when only its threads say what is happening. */
    now: current,
    /** The last note, when a thread has started since it was written. */
    earlier: current === null && note ? { text: note, at: notedAt } : null,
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
    parts: { done: parts.filter((part) => part.status === "done").length, total: parts.length },
    /** Nothing at all is recorded, which one line says better than three. */
    blank:
      !closed &&
      note === "" &&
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

/** How far the proof is, in words. */
export function goalProofLabel(
  { required, passed, checks, parts, closed }: GoalBrief,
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
            : `All ${required} checks passed`;
  return parts.total > 0 ? `${counted} · ${parts.done} of ${parts.total} parts` : counted;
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

/**
 * What has happened on a goal, newest first, from its current record. It leaves out what still
 * waits: open questions, approvals and unproven checks show above it.
 */
export function goalTimeline({ goal, subgoals }: Pick<GoalBriefRow, "goal" | "subgoals">) {
  const steps: GoalStep[] = [
    { id: goal.id, at: goal.createdAt, text: "Added", tone: "plain", proof: null },
  ];
  if ((goal.status === "done" || goal.status === "dropped") && goal.statusChangedAt)
    steps.push({
      id: `${goal.id}:closed`,
      at: goal.statusChangedAt,
      text: goal.status === "done" ? "Finished" : "Dropped",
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
