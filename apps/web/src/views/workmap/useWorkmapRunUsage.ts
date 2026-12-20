import { RegistryContext } from "@effect/atom-react";
import type { RunId, ScopedThreadRef } from "@weave/contracts";
import { useContext, useEffect } from "react";

import { DeferEnvironmentQueries, useEnvironmentQuery } from "../../state/query";
import { threadInsightsGet } from "../../state/threadInsights";
import { environmentThreadShells } from "../../state/threads";

export function useWorkmapRunUsage(thread: ScopedThreadRef, runId: RunId, enabled: boolean) {
  const { environmentId, threadId } = thread;
  const registry = useContext(RegistryContext);
  const deferred = useContext(DeferEnvironmentQueries);
  const query = useEnvironmentQuery(
    enabled ? threadInsightsGet({ environmentId, input: { threadId, runId } }) : null,
  );
  const { refresh } = query;

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- refreshes the open usage query when its run finishes
  useEffect(() => {
    if (!enabled || deferred) return;
    const shell = environmentThreadShells.threadShellAtom({ environmentId, threadId });
    const initial = registry.get(shell)?.latestRun;
    let finished = initial?.runId === runId && initial.completedAt !== null;
    return registry.subscribe(shell, (next) => {
      const run = next?.latestRun;
      if (!finished && run?.runId === runId && run.completedAt !== null) {
        finished = true;
        refresh();
      }
    });
  }, [deferred, enabled, environmentId, refresh, registry, runId, threadId]);

  return query;
}
