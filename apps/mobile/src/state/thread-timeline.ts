import { threadKey } from "@t3tools/client-runtime/state/entities";
import { createEnvironmentRpcQueryAtomFamily } from "@t3tools/client-runtime/state/runtime";
import { WS_METHODS, type ScopedThreadRef } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";
import { useReadScopedQuery } from "./read-scoped-query";
import { environmentThreadShells } from "./threads";

/**
 * Changes when the thread's own run is requested, starts or ends. Delegate lanes refresh on the
 * sheet's Refresh, because the shell rows on this device need not carry every descendant.
 */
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
  }).pipe(Atom.withLabel(`mobile-thread-timeline:run-signal:${threadKey(ref)}`));
});

const readThreadTimeline = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "mobile:thread-timeline",
  tag: WS_METHODS.threadTimelineGet,
  staleTimeMs: 0,
  idleTtlMs: 0,
  refreshTrigger: ({ environmentId, input }) =>
    runSignalAtom(JSON.stringify({ environmentId, threadId: input.threadId })),
});

/** The thread's runs and its delegates', read while the caller is mounted. */
export function useThreadTimeline(ref: ScopedThreadRef) {
  return useReadScopedQuery(ref.environmentId, () =>
    readThreadTimeline({ environmentId: ref.environmentId, input: { threadId: ref.threadId } }),
  );
}
