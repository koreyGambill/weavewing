import { useAtomValue } from "@effect/atom-react";
import type { ScopedThreadRef } from "@weave/contracts";

import { workLockSubject, type WorkTab } from "../components/ToolSidebar.logic";
import { bitwingAvailable } from "../state/bitwing";
import { useToolSidebarStore } from "../toolSidebarStore";
import { useGlobalViewEnvironmentId } from "./globalViewEnvironment";

function useBitwingAvailable(thread: ScopedThreadRef | null): boolean {
  return useAtomValue(bitwingAvailable(useGlobalViewEnvironmentId(thread)));
}

/** The Work tabs a lock on `thread` holds, naming Bitwing where Work offers it for that thread. */
export function useWorkLockSubject(thread: ScopedThreadRef | null): string {
  return workLockSubject(useBitwingAvailable(thread));
}

/**
 * The Work tab the side panel shows for `thread`: its stored tab, or Workmap when that is Bitwing
 * and the thread's connection cannot read it. The header, lock and promotion follow this tab.
 */
export function usePanelWorkTab(thread: ScopedThreadRef | null): WorkTab {
  const stored = useToolSidebarStore((state) => state.workTab);
  const bitwing = useBitwingAvailable(thread);
  return stored === "work-map:bitwing" && !bitwing ? "work-map:workmap" : stored;
}
