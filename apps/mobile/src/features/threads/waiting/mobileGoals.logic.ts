import { prioritizeGoalRows } from "@weave/client-runtime/goal-runtime";
import { goalsAsks, goalsAsksLabel } from "@weave/client-runtime/goal-brief";
import type { GoalFlag } from "@weave/client-runtime/state/thread-flags";
import {
  goalBroken,
  goalNow,
  goalNeed,
  goalReason,
  goalSettled,
  goalStripCounts,
  visibleGoalRows,
  type InitiativeGoalRow,
} from "@weave/client-runtime/goals";

export type GoalSummaryTone = "warning" | "danger" | "primary" | "muted";

/**
 * The collapsed line's second text: what waits on the user, else what is happening now. `halt`
 * carries a recorded pause or block, with its reason, whenever `text` speaks of something else, such
 * as a session still running, so neither hides the other.
 */
export function goalLineDetail(row: Parameters<typeof goalNow>[0]) {
  const recorded = row.goal.status;
  const halted = goalReason(row.goal);
  const haltText =
    recorded === "paused" || recorded === "blocked"
      ? halted
        ? `${halted.label}: ${halted.reason}`
        : recorded === "paused"
          ? "Paused"
          : "Blocked"
      : null;
  if (goalBroken(row.goal))
    return {
      kind: null,
      text: "No longer holds",
      tone: "danger" as const,
      at: null,
      live: false,
      halt: null,
    };
  if (row.status.kind === "on you" || row.status.kind === "marked")
    return {
      kind: null,
      text:
        row.status.kind === "marked"
          ? (goalNeed(row.goal) ?? "marked needs you, no question tagged")
          : `${row.status.count} ${row.status.count === 1 ? "question" : "questions"} on you`,
      tone: "warning" as const,
      at: null,
      live: false,
      halt: haltText,
    };
  const now = goalNow(row);
  const tone: GoalSummaryTone =
    now.kind === "working" ? "primary" : now.kind === "needs you" ? "warning" : "muted";
  return { ...now, tone, halt: now.kind === recorded ? null : haltText };
}

/**
 * The sheet's one-line summary, most pressing first: what waits on you, goals marked needs you,
 * threads working now, then open goals and the paused or blocked among them. A count that may be
 * short ends in "+".
 */
export function goalSummaryParts(
  rows: Parameters<typeof goalStripCounts>[0] & Parameters<typeof goalsAsks>[0],
  context: Parameters<typeof goalsAsks>[1],
): ReadonlyArray<{ readonly text: string; readonly tone: GoalSummaryTone }> {
  const counts = goalStripCounts(rows);
  const onYou = goalsAsksLabel(goalsAsks(rows, context), counts.incomplete);
  const parts: { text: string; tone: GoalSummaryTone }[] = [];
  if (onYou !== null) parts.push({ text: onYou, tone: "warning" });
  if (counts.marked > 0) parts.push({ text: `${counts.marked} marked`, tone: "warning" });
  if (counts.working > 0)
    parts.push({
      text: `${counts.working} ${counts.working === 1 ? "thread" : "threads"} working`,
      tone: "primary",
    });
  if (counts.open > 0)
    parts.push({
      text: `${counts.open} open ${counts.open === 1 ? "goal" : "goals"}`,
      tone: "muted",
    });
  for (const { status, count, label } of counts.recorded)
    parts.push({ text: `${count} ${label}`, tone: status === "blocked" ? "danger" : "muted" });
  return parts.length > 0 ? parts : [{ text: "none open", tone: "muted" }];
}

/**
 * An initiative's rows as the sheet lists them: open goals with the most pressing first and each
 * subgoal under its parent; finished goals only when shown, or dimmed as context above an open
 * subgoal. `finished` counts every finished goal for the toggle, so not one that no longer holds.
 */
export function goalSheetRows<
  R extends Pick<InitiativeGoalRow, "goal" | "requests" | "attention" | "latest">,
>(rows: readonly R[], showFinished: boolean) {
  const visible = visibleGoalRows(rows, showFinished);
  const context = new Set(visible.filter((entry) => entry.context).map((entry) => entry.row));
  return {
    rows: prioritizeGoalRows(visible.map((entry) => entry.row)).map((row) => ({
      row,
      context: context.has(row),
    })),
    finished: rows.filter((row) => goalSettled(row.goal)).length,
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
