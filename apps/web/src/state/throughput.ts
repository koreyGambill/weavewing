import { WS_METHODS } from "@t3tools/contracts";
import { createEnvironmentGuardedRpcQueryAtomFamily } from "@t3tools/client-runtime/state/runtime";

import { connectionAtomRuntime } from "../connection/runtime";

/**
 * One environment's throughput summary. Mounted only while the view is shown, so closing or
 * hiding it drops the request; `permissionAtom` gates the view on `diagnostics:read`.
 */
export const throughputSummary = createEnvironmentGuardedRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "throughput:summary",
  tag: WS_METHODS.throughputSummary,
  staleTimeMs: 0,
  idleTtlMs: 0,
});
