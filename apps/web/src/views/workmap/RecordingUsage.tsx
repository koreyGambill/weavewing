import { AuthOrchestrationReadScope, type RunId, type ScopedThreadRef } from "@weave/contracts";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import { useEnvironmentScope } from "../../state/session";
import { recordingRunUsage } from "./WorkmapEvidence.logic";
import { useWorkmapRunUsage } from "./useWorkmapRunUsage";

export function RecordingUsage({ thread, runId }: { thread: ScopedThreadRef; runId: RunId }) {
  const [open, setOpen] = useState(false);
  const canRead = useEnvironmentScope(thread.environmentId, AuthOrchestrationReadScope);
  const query = useWorkmapRunUsage(thread, runId, open && canRead);
  if (!canRead)
    return (
      <p className="text-muted-foreground">Recording run usage requires thread read access.</p>
    );
  const usage = query.data && recordingRunUsage(query.data, thread.threadId, runId);
  return (
    <div className="space-y-1">
      <Button size="xs" variant="outline" aria-expanded={open} onClick={() => setOpen(!open)}>
        Recording run usage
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
          <p role="status">Loading recording run usage…</p>
        ) : !usage ? (
          <p>Recording run unavailable.</p>
        ) : (
          <>
            <p>
              Recording run {usage.run.ordinal}
              {usage.models.length > 0 && ` · ${usage.models.join(", ")}`}
            </p>
            {usage.totals.measuredTurns === 0 ? (
              <p>No provider token counts available.</p>
            ) : (
              <p>
                {usage.totals.complete ? "Provider-reported" : "Partial provider-reported"}{" "}
                main-agent tokens · {usage.totals.input?.toLocaleString() ?? "Unknown"} input ·{" "}
                {usage.totals.output?.toLocaleString() ?? "Unknown"} output
              </p>
            )}
          </>
        ))}
    </div>
  );
}
