import { createEnvironmentRpcQueryAtomFamily } from "@t3tools/client-runtime/state/runtime";
import { WS_METHODS, type ScopedThreadRef, type ThreadInsightsGetInput } from "@t3tools/contracts";

import { connectionAtomRuntime } from "../connection/runtime";
import { useReadScopedQuery } from "./read-scoped-query";

const readThreadInsights = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "mobile:thread-insights",
  tag: WS_METHODS.threadInsightsGet,
  staleTimeMs: 0,
  idleTtlMs: 0,
});

/** A thread's file and skill loads and token usage for one run selection, read while mounted. */
export function useThreadInsights(
  ref: ScopedThreadRef,
  selection: Omit<ThreadInsightsGetInput, "threadId">,
) {
  return useReadScopedQuery(ref.environmentId, () =>
    readThreadInsights({
      environmentId: ref.environmentId,
      input: { threadId: ref.threadId, ...selection },
    }),
  );
}
