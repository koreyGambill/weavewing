import { createContext, useContext } from "react";
import type { ScopedThreadRef } from "@weave/contracts";
import {
  DETAILS_PARTS,
  type DetailsDestination,
  type DetailsDestinations,
  type DetailsPart,
} from "../ToolSidebar.logic";

export const ThreadDetailsDestination = createContext<DetailsDestinations<HTMLElement>>({});

/** Where each part of a thread's details card shows instead of the card, when a view holds it. */
export function useThreadDetailsDestinations(
  threadRef: ScopedThreadRef | null,
): DetailsDestinations<HTMLElement> {
  const destinations = useContext(ThreadDetailsDestination);
  if (threadRef === null) return {};
  const shown: { [Part in DetailsPart]?: DetailsDestination<HTMLElement> } = {};
  for (const part of DETAILS_PARTS) {
    const destination = destinations[part];
    if (
      destination?.threadRef.environmentId === threadRef.environmentId &&
      destination.threadRef.threadId === threadRef.threadId
    ) {
      shown[part] = destination;
    }
  }
  return shown;
}
