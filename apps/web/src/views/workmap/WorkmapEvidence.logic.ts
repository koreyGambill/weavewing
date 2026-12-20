import type { RunId, ThreadId, ThreadInsights } from "@weave/contracts";
import { reportedUsageTotals } from "../../components/insights/insightDisplay";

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
