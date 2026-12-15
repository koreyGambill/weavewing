import { prioritizeGoalRows } from "@weave/client-runtime/goal-runtime";
import {
  goalFinished,
  goalStripCounts,
  visibleGoalRows,
  type InitiativeGoalRow,
} from "@weave/client-runtime/goals";

export type GoalSummaryTone = "warning" | "primary" | "muted";

/**
 * The sheet's one-line summary of open goals, most pressing first: questions on you, goals marked
 * needs you, helpers running, then recorded statuses. A count that may be short ends in "+".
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
  if (counts.running > 0)
    parts.push({
      text: `${counts.running} ${counts.running === 1 ? "helper" : "helpers"} running`,
      tone: "primary",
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
