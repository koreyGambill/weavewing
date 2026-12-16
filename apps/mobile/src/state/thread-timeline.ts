import { createEnvironmentRpcQueryAtomFamily } from "@weave/client-runtime/state/runtime";
import { WS_METHODS, type ScopedThreadRef } from "@weave/contracts";

import { connectionAtomRuntime } from "../connection/runtime";
import { useReadScopedQuery } from "./read-scoped-query";
import { threadRunSignal } from "./thread-run-signal";

// Delegate lanes refresh on the sheet's Refresh, because the shell rows on this device need not
// carry every descendant.
const readThreadTimeline = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "mobile:thread-timeline",
  tag: WS_METHODS.threadTimelineGet,
  staleTimeMs: 0,
  idleTtlMs: 0,
  refreshTrigger: ({ environmentId, input }) => threadRunSignal(environmentId, input.threadId),
});

/** The thread's runs and its delegates', read while the caller is mounted. */
export function useThreadTimeline(ref: ScopedThreadRef) {
  return useReadScopedQuery(ref.environmentId, () =>
    readThreadTimeline({ environmentId: ref.environmentId, input: { threadId: ref.threadId } }),
  );
}
