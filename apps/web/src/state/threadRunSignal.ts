import { scopeThreadRef } from "@weave/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@weave/contracts";
import { Atom } from "effect/reactivity";

import { environmentThreadShells } from "./threads";

// The thread's latest run and whether it is still open. Shell updates within one run leave it
// unchanged, so nothing that reads it refreshes on them.
const runKey = Atom.family((key: string) => {
  const [environmentId, threadId] = JSON.parse(key) as [EnvironmentId, ThreadId];
  return Atom.make((get) => {
    const run = get(
      environmentThreadShells.threadShellAtom(scopeThreadRef(environmentId, threadId)),
    )?.latestRun;
    return run ? `${run.runId}:${run.completedAt === null ? "open" : "done"}` : null;
  }).pipe(Atom.withLabel(`thread-run:key:${key}`));
});

// Ticks every 5 seconds while a thread with an open run reads it, and stops once none does.
const openRunTick = Atom.make(() => Date.now()).pipe(
  Atom.withRefresh("5 seconds"),
  Atom.withLabel("thread-run:open-tick"),
);

const runSignal = Atom.family((key: string) =>
  Atom.make((get) => {
    const run = get(runKey(key));
    return run?.endsWith(":open") ? `${run}:${get(openRunTick)}` : run;
  }).pipe(Atom.withLabel(`thread-run:signal:${key}`)),
);

/**
 * Changes when the thread starts or finishes a run, and every 5 seconds while one is open, which
 * is when its agent writes. An idle thread's signal holds still, so a query refreshed by it costs
 * nothing while the chat is idle.
 */
export function threadRunSignal(environmentId: EnvironmentId, threadId: ThreadId) {
  return runSignal(JSON.stringify([environmentId, threadId]));
}
