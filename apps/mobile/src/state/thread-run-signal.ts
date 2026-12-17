import { latestRunEnd } from "@weave/client-runtime/override-activity";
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

const environmentRunEnd = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) =>
    latestRunEnd(get(environmentThreadShells.environmentThreadsAtom(environmentId))),
  ).pipe(Atom.withLabel(`mobile-thread:environment-run-end:${environmentId}`)),
);

const runOrEnvironmentEndSignal = Atom.family((key: string) => {
  const ref = JSON.parse(key) as ScopedThreadRef;
  return Atom.make((get) =>
    [get(runSignalAtom(key)), get(environmentRunEnd(ref.environmentId))].join("\n"),
  ).pipe(Atom.withLabel(`mobile-thread:run-or-environment-end:${threadKey(ref)}`));
});

/**
 * `threadRunSignal`, which also changes when any thread in the environment finishes a run. Another
 * thread's agent writes while its own run is open, so this reaches an idle thread without polling.
 */
export function threadOrEnvironmentRunSignal(environmentId: EnvironmentId, threadId: ThreadId) {
  return runOrEnvironmentEndSignal(JSON.stringify({ environmentId, threadId }));
}
