import { threadKey } from "@weave/client-runtime/state/entities";
import type { EnvironmentId, ScopedThreadRef, ThreadId } from "@weave/contracts";
import { Atom } from "effect/reactivity";

import { environmentThreadShells } from "./threads";

const runSignalAtom = Atom.family((key: string) => {
  const ref = JSON.parse(key) as ScopedThreadRef;
  return Atom.make((get) => {
    const shell = get(environmentThreadShells.threadShellAtom(ref));
    if (!shell) return null;
    const { latestRun, runtime } = shell;
    return [
      latestRun?.runId,
      latestRun?.status,
      latestRun?.startedAt,
      latestRun?.completedAt,
      runtime?.activeRunId,
      runtime?.status,
    ].join(":");
  }).pipe(Atom.withLabel(`mobile-thread:run-signal:${threadKey(ref)}`));
});

/**
 * Changes when the thread's own run is requested, starts or ends, and holds still while it is
 * idle, so a query it refreshes costs nothing in a quiet chat.
 */
export function threadRunSignal(environmentId: EnvironmentId, threadId: ThreadId) {
  return runSignalAtom(JSON.stringify({ environmentId, threadId }));
}
