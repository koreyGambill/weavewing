import type { ScopedThreadRef } from "@t3tools/contracts";

import { usePrimaryEnvironmentId } from "../state/environments";

/** The environment a view about one server reads: the thread it sits beside, else the primary. */
export function useGlobalViewEnvironmentId(threadRef: ScopedThreadRef | null) {
  const primary = usePrimaryEnvironmentId();
  return threadRef?.environmentId ?? primary;
}
