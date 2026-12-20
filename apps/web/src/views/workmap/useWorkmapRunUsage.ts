import { useAtomMount } from "@effect/atom-react";
import type { RunId, ScopedThreadRef } from "@weave/contracts";
import { Atom } from "effect/reactivity";
import { useContext } from "react";

import { DeferEnvironmentQueries, useEnvironmentQuery } from "../../state/query";
import { threadInsightsGet } from "../../state/threadInsights";
import { environmentThreadShells } from "../../state/threads";

const idle = Atom.make<void>(undefined);

// Latest runs and check history can show the same run at the same time.
const refreshOnCompletion = Atom.family(
  ({ environmentId, threadId, runId }: ScopedThreadRef & { runId: RunId }) =>
    Atom.make((get) => {
      const shell = environmentThreadShells.threadShellAtom({ environmentId, threadId });
      const initial = get.once(shell)?.latestRun;
      if (initial?.runId === runId && initial.completedAt !== null) return;
      let finished = false;
      get.subscribe(shell, (next) => {
        const run = next?.latestRun;
        if (!finished && run?.runId === runId && run.completedAt !== null) {
          finished = true;
          get.refresh(threadInsightsGet({ environmentId, input: { threadId, runId } }));
        }
      });
    }).pipe(Atom.setIdleTTL(0)),
);

export function useWorkmapRunUsage(thread: ScopedThreadRef, runId: RunId, enabled: boolean) {
  const { environmentId, threadId } = thread;
  const deferred = useContext(DeferEnvironmentQueries);
  const query = useEnvironmentQuery(
    enabled ? threadInsightsGet({ environmentId, input: { threadId, runId } }) : null,
  );
  useAtomMount(
    enabled && !deferred ? refreshOnCompletion({ environmentId, threadId, runId }) : idle,
  );
  return query;
}
