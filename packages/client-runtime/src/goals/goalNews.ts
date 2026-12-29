import {
  brokenFinding,
  type GoalEvidenceReport,
  type Group,
  type GroupHistoryPage,
} from "@weave/contracts";

import { goalNoteLead } from "./goalBrief.ts";
import { goalReason } from "./goals.ts";
import { goalBroken } from "./goalState.ts";

/** How a goal stands now, for a reader who was away. In the order in which it is told. */
export const GOAL_NEWS_KINDS = ["wrong", "stuck", "works", "progress", "dropped"] as const;
export type GoalNewsKind = (typeof GOAL_NEWS_KINDS)[number];

export interface GoalNews {
  readonly goal: Pick<Group, "id" | "name">;
  readonly kind: GoalNewsKind;
  /** One sentence as an agent or the user wrote it, or null when nobody said anything about it. */
  readonly text: string | null;
  readonly at: string;
  /** The report's number in the arc's history, for a link to it. */
  readonly sequence: number | null;
}

interface Report {
  readonly sequence: number;
  readonly at: string;
  readonly report: GoalEvidenceReport;
}
interface MovedGoal {
  readonly goal: Group;
  /** When its last turn ended with an error, if no thread has gone on with the goal since. */
  readonly failedAt?: string | null;
}

const time = (at: string | null | undefined) => (at ? Date.parse(at) : -Infinity);

/** When something was last reported on a goal, or its status changed, by its server's clock. */
export const goalMovedAt = (goal: Group) =>
  Math.max(
    time(goal.reportedAt),
    time(goal.statusChangedAt),
    time(goalBroken(goal) ? brokenFinding(goal.keepChecking!)?.at : undefined),
  );

const DELIVERIES: ReadonlySet<string> = new Set(["landing", "release", "install"]);

/** Words of the process alone, with nothing about what is different now. */
const PROCESS_ONLY = [
  /^[^,:;]*\b(needs?|after|requires?) (\w+ )?fixes\b[^,:;]*$/i,
  /^[^,:;]*\b(is|are|was|were|has been|have been|got) (now )?(reviewed|re-checked|accepted|approved|landed|merged|installed|released|committed)\b[^,:;]*$/i,
  /^(reviewed|accepted|approved|landed|merged|installed|released|committed)\b[^:;]*$/i,
  /^[^,:;]*\breview (rejects|accepts|approves|passed|failed)\b/i,
];

/**
 * Reports begin with a headline, but some agents put several sentences into it. One that only says
 * that something was reviewed or landed says nothing about the goal, so it counts as none.
 */
const headline = ({ report }: Report) => {
  const lead = goalNoteLead(report.summary)?.trim();
  return lead &&
    !PROCESS_ONLY.some((pattern) => pattern.test(lead.replace(/(?<=\d):(?=\d)|\.$/g, "")))
    ? lead
    : null;
};

/** Work that changes something, so it may have mended what failed before. */
const BUILDS: ReadonlySet<string> = new Set(["implementation", ...DELIVERIES]);

/** A build says that it failed, a check that it passed. */
const isGood = ({ report: { kind, result } }: Report) =>
  result === "passed" || (result === undefined && BUILDS.has(kind));

const work = ({ report }: Report) => report.subject?.trim().toLowerCase();

/** A good report of any kind ends an earlier failure, unless both name what they are about. */
const stillFailed = (failure: Report, newer: readonly Report[]) =>
  failure.report.result === "failed" &&
  !newer.some(
    (later) => isGood(later) && (!work(later) || !work(failure) || work(later) === work(failure)),
  );

function newsOf(
  { goal, failedAt = null }: MovedGoal,
  told: readonly Report[],
  since: number,
): GoalNews | null {
  const say = (
    kind: GoalNewsKind,
    at: string,
    text: string | null,
    sequence: number | null = null,
  ): GoalNews => ({ goal, kind, at, text: text?.trim() || null, sequence });

  const statusAt = time(goal.statusChangedAt) > since ? goal.statusChangedAt! : null;
  if (goal.status === "dropped")
    return statusAt === null
      ? null
      : say("dropped", statusAt, goal.statusReason ?? goalNoteLead(goal.notes));
  const broken = goalBroken(goal) ? brokenFinding(goal.keepChecking!) : undefined;
  if (broken) return say("wrong", broken.at, broken.sentence);

  const reports = told.filter(({ report }) => report.result !== "skipped");
  const doneAt = goal.status === "done" ? time(goal.statusChangedAt) : -Infinity;
  const failed = reports.find(
    (report, index) => time(report.at) > doneAt && stillFailed(report, reports.slice(0, index)),
  );
  if (failed) return say("wrong", failed.at, headline(failed), failed.sequence);
  if (failedAt !== null && time(failedAt) > Math.max(since, time(reports[0]?.at)))
    return say("wrong", failedAt, "The work stopped with an error.");
  const halted = goalReason(goal);
  if (halted && statusAt) return say("stuck", statusAt, halted.reason);

  const last = reports.find(({ report }) => report.result !== "failed");
  const works =
    goal.status === "done" ||
    (last !== undefined && DELIVERIES.has(last.report.kind) && last.report.result === "passed");
  if (last) return say(works ? "works" : "progress", last.at, headline(last), last.sequence);
  // A report that could not be read, or was made while the goal was in another arc. It may tell of
  // a failure, so only a goal finished after it works.
  if (told.length === 0 && goal.reportedAt && time(goal.reportedAt) > since)
    return say(doneAt >= time(goal.reportedAt) ? "works" : "progress", goal.reportedAt, null);
  return goal.status === "done" && statusAt
    ? say("works", statusAt, goalNoteLead(goal.notes))
    : null;
}

/**
 * One sentence for each goal that moved after `since`, what needs a look first. It tells only what
 * is recorded, and silence is not news.
 */
export function goalNews(
  goals: readonly MovedGoal[],
  /** The reports since then, newest first. */
  entries: GroupHistoryPage["entries"],
  since: number,
): GoalNews[] {
  const reports = new Map<string, Report[]>();
  for (const { sequence, occurredAt: at, evidence } of entries) {
    if (!evidence) continue;
    const known = reports.get(evidence.goalId) ?? [];
    reports.set(evidence.goalId, [...known, { sequence, at, report: evidence.report }]);
  }
  return goals
    .flatMap((moved) => newsOf(moved, reports.get(moved.goal.id) ?? [], since) ?? [])
    .sort(
      (a, b) =>
        GOAL_NEWS_KINDS.indexOf(a.kind) - GOAL_NEWS_KINDS.indexOf(b.kind) ||
        time(b.at) - time(a.at),
    );
}
