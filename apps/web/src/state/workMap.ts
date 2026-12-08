import { WS_METHODS } from "@weave/contracts";
import { createEnvironmentGuardedRpcQueryAtomFamily } from "@weave/client-runtime/state/runtime";

import { connectionAtomRuntime } from "../connection/runtime";

/**
 * Deterministic, VCS-anchored work map snapshot for one environment.
 * Guarded by `orchestration:read` (`AuthOrchestrationReadScope`).
 */
export const workMapSnapshot = createEnvironmentGuardedRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "work-map:snapshot",
  tag: WS_METHODS.workMapSnapshot,
  staleTimeMs: 0,
  idleTtlMs: 0,
});
