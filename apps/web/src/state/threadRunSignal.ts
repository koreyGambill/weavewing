import { scopeThreadRef } from "@weave/client-runtime/environment";
import { latestRunEnd } from "@weave/client-runtime/override-activity";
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

// Each ticks while a thread with an open run reads it, and stops once none does.
const openRunTick = (period: "5 seconds" | "15 seconds") =>
  Atom.make(() => Date.now()).pipe(
    Atom.withRefresh(period),
    Atom.withLabel(`thread-run:open-tick:${period}`),
  );
const fastOpenRunTick = openRunTick("5 seconds");
const slowOpenRunTick = openRunTick("15 seconds");

const runSignalWith = (tick: typeof fastOpenRunTick, label: string) =>
  Atom.family((key: string) =>
    Atom.make((get) => {
      const run = get(runKey(key));
      return run?.endsWith(":open") ? `${run}:${get(tick)}` : run;
    }).pipe(Atom.withLabel(`${label}:${key}`)),
  );
const runSignal = runSignalWith(fastOpenRunTick, "thread-run:signal");
const slowRunSignal = runSignalWith(slowOpenRunTick, "thread-run:slow-signal");

/**
 * Changes when the thread starts or finishes a run, and every 5 seconds while one is open, which
 * is when its agent writes. An idle thread's signal holds still, so a query refreshed by it costs
 * nothing while the chat is idle.
 */
export function threadRunSignal(environmentId: EnvironmentId, threadId: ThreadId) {
  return runSignal(JSON.stringify([environmentId, threadId]));
}

const environmentRunEnd = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) =>
    latestRunEnd(get(environmentThreadShells.environmentThreadsAtom(environmentId))),
  ).pipe(Atom.withLabel(`thread-run:environment-end:${environmentId}`)),
);

const runOrEnvironmentEndSignal = Atom.family((key: string) => {
  const [environmentId, threadId] = JSON.parse(key) as [EnvironmentId, ThreadId];
  return Atom.make((get) =>
    [get(slowRunSignal(key)), get(environmentRunEnd(environmentId))].join("\n"),
  ).pipe(Atom.withLabel(`thread-run:signal-or-environment-end:${threadId}`));
});

/**
 * `threadRunSignal` at every 15 seconds while the run is open, which also changes when any thread
 * in the environment finishes a run. Another thread's agent writes while its own run is open, so
 * this reaches an idle thread without polling.
 */
export function threadOrEnvironmentRunSignal(environmentId: EnvironmentId, threadId: ThreadId) {
  return runOrEnvironmentEndSignal(JSON.stringify([environmentId, threadId]));
}
