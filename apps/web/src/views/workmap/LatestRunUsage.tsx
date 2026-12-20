import { AuthOrchestrationReadScope, type RunId, type ScopedThreadRef } from "@weave/contracts";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { threadInsightsGet } from "../../state/threadInsights";
import { recordingRunUsage } from "./WorkmapEvidence.logic";

export function LatestRunUsage({ thread, runId }: { thread: ScopedThreadRef; runId: RunId }) {
  const [open, setOpen] = useState(false);
  const canRead = useEnvironmentScope(thread.environmentId, AuthOrchestrationReadScope);
  const query = useEnvironmentQuery(
    open && canRead
      ? threadInsightsGet({
          environmentId: thread.environmentId,
          input: { threadId: thread.threadId, runId },
        })
      : null,
  );
  if (!canRead) return null;
  const usage = query.data && recordingRunUsage(query.data, thread.threadId, runId);
  return (
    <div className="px-2 py-1 text-muted-foreground">
      <Button size="xs" variant="ghost" aria-expanded={open} onClick={() => setOpen(!open)}>
        Latest run tokens
      </Button>
      {open &&
        (query.error ? (
          <p role="alert">
            {query.error}{" "}
            <Button size="xs" variant="ghost" onClick={query.refresh}>
              Retry
            </Button>
          </p>
        ) : !query.data ? (
          <p role="status">Loading latest run tokens…</p>
        ) : !usage?.totals.measuredTurns ? (
          <p>No provider token counts available.</p>
        ) : (
          <p>
            {usage.totals.complete ? "Provider-reported" : "Partial provider-reported"} main-agent
            tokens · {usage.totals.input?.toLocaleString() ?? "Unknown"} input ·{" "}
            {usage.totals.output?.toLocaleString() ?? "Unknown"} output
          </p>
        ))}
    </div>
  );
}
