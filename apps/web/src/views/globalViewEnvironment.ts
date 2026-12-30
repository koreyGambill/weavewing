import type { EnvironmentId, ScopedThreadRef } from "@weave/contracts";
import { createContext, useContext } from "react";

import { usePrimaryEnvironmentId } from "../state/environments";

/** The computer that views beside no thread read, where their host has chosen one, as the drop-down does. */
export const ChosenViewEnvironment = createContext<EnvironmentId | null>(null);

/**
 * The environment a view about one server reads: that of the thread it sits beside, else the one its
 * host chose, else the primary.
 */
export function useGlobalViewEnvironmentId(threadRef: ScopedThreadRef | null) {
  const primary = usePrimaryEnvironmentId();
  const chosen = useContext(ChosenViewEnvironment);
  return threadRef?.environmentId ?? chosen ?? primary;
}
