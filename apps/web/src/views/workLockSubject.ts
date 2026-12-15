import { useAtomValue } from "@effect/atom-react";
import type { ScopedThreadRef } from "@weave/contracts";

import { workLockSubject } from "../components/ToolSidebar.logic";
import { bitwingAvailable } from "../state/bitwing";
import { useGlobalViewEnvironmentId } from "./globalViewEnvironment";

/** The Work tabs a lock on `thread` holds, naming Bitwing where Work offers it for that thread. */
export function useWorkLockSubject(thread: ScopedThreadRef | null): string {
  const environmentId = useGlobalViewEnvironmentId(thread);
  return workLockSubject(useAtomValue(bitwingAvailable(environmentId)));
}
