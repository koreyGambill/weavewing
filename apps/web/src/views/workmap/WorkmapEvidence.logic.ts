import type {
  GoalCheck,
  GroupId,
  GroupHistoryPage,
  RunId,
  ThreadId,
  ThreadInsights,
} from "@weave/contracts";
import { changedCheckVersions } from "../../components/initiative/goalHistory.logic";
import { reportedUsageTotals } from "../../components/insights/insightDisplay";

/** Selects recorded versions of this check from an initiative history page. */
export function checkHistory(
  entries: GroupHistoryPage["entries"],
  goalId: GroupId,
  check: GoalCheck,
) {
  return entries.flatMap((entry) =>
    entry.changes.flatMap((change) =>
      change.entity === "group" && change.after?.id === goalId
        ? changedCheckVersions(change).flatMap(({ after }) =>
            after.id === check.id && after.version <= check.version
              ? [{ entry, check: after }]
              : [],
          )
        : [],
    ),
  );
}

/** Reads only usage and model evidence attributed to the requested recording run. */
export function recordingRunUsage(data: ThreadInsights, threadId: ThreadId, runId: RunId) {
  if (data.threadId !== threadId || data.selectedRunId !== runId) return null;
  const run = data.runs.find(({ id }) => id === runId);
  if (!run) return null;
  const totals = reportedUsageTotals(data.usage.filter((point) => point.runId === runId));
  const models = [
    ...new Set(
      data.footprints
        .filter((point) => point.threadId === threadId && point.runId === runId)
        .map((point) => point.model)
        .filter(Boolean),
    ),
  ];
  return { run, totals, models };
}
