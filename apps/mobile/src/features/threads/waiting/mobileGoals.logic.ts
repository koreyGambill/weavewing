import { prioritizeGoalRows } from "@weave/client-runtime/goal-runtime";
import type { GoalFlag } from "@weave/client-runtime/state/thread-flags";
import {
  goalFinished,
  goalStripCounts,
  visibleGoalRows,
  type InitiativeGoalRow,
} from "@weave/client-runtime/goals";

export type GoalSummaryTone = "warning" | "primary" | "muted";

/**
 * The sheet's one-line summary, most pressing first: questions on you, goals marked needs you,
 * sessions working now, then open goals and the paused or blocked among them. A count that may be
 * short ends in "+".
 */
export function goalSummaryParts(
  rows: Parameters<typeof goalStripCounts>[0],
): ReadonlyArray<{ readonly text: string; readonly tone: GoalSummaryTone }> {
  const counts = goalStripCounts(rows);
  const parts: { text: string; tone: GoalSummaryTone }[] = [];
  if (counts.onYou > 0 || counts.incomplete)
    parts.push({
      text:
        counts.onYou === 0
          ? "on you: can't check all"
          : `${counts.onYou}${counts.incomplete ? "+" : ""} on you`,
      tone: "warning",
    });
  if (counts.marked > 0) parts.push({ text: `${counts.marked} marked`, tone: "warning" });
  if (counts.working > 0)
    parts.push({
      text: `${counts.working} ${counts.working === 1 ? "session" : "sessions"} working`,
      tone: "primary",
    });
  if (counts.open > 0)
    parts.push({
      text: `${counts.open} open ${counts.open === 1 ? "goal" : "goals"}`,
      tone: "muted",
    });
  for (const { count, label } of counts.recorded)
    parts.push({ text: `${count} ${label}`, tone: "muted" });
  return parts.length > 0 ? parts : [{ text: "none open", tone: "muted" }];
}

/**
 * An initiative's rows as the sheet lists them: open goals with the most pressing first and each
 * subgoal under its parent; finished goals only when shown, or dimmed as context above an open
 * subgoal. `finished` counts every finished goal for the toggle.
 */
export function goalSheetRows<R extends Pick<InitiativeGoalRow, "goal" | "attention" | "latest">>(
  rows: readonly R[],
  showFinished: boolean,
) {
  const visible = visibleGoalRows(rows, showFinished);
  const context = new Set(visible.filter((entry) => entry.context).map((entry) => entry.row));
  return {
    rows: prioritizeGoalRows(visible.map((entry) => entry.row)).map((row) => ({
      row,
      context: context.has(row),
    })),
    finished: rows.filter((row) => goalFinished(row.goal.status)).length,
  };
}

const SETTLED_FLAG_NOTE = { received: "Got it", dismissed: "Dismissed" } as const;

/**
 * A goal's flags as links to their threads, open ones apart from those received or dismissed,
 * each named by its ref and reason and noted with its thread and how it was settled.
 */
export function goalFlagLinks(flags: ReadonlyArray<GoalFlag>) {
  const link = ({ thread, threadTitle, flag }: GoalFlag) => ({
    key: `${thread.environmentId}:${thread.threadId}:${flag.ref}`,
    thread,
    label: `${flag.ref} ${flag.reason}`,
    note: flag.state === "open" ? threadTitle : `${threadTitle} · ${SETTLED_FLAG_NOTE[flag.state]}`,
  });
  return {
    open: flags.filter((entry) => entry.flag.state === "open").map(link),
    settled: flags.filter((entry) => entry.flag.state !== "open").map(link),
  };
}
