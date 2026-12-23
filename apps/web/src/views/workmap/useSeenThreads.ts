import { scopedThreadKey, scopeThreadRef } from "@weave/client-runtime/environment";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/models";

import { resolveThreadLastVisitedAt } from "../../components/Sidebar.logic";
import { useUiStateStore } from "../../uiStateStore";

/** The threads with when the user last opened each, here or elsewhere, as the sidebar reads it. */
export function useSeenThreads(threads: ReadonlyArray<EnvironmentThreadShell>) {
  const visitedLocally = useUiStateStore((state) => state.threadLastVisitedAtById);
  return threads.map((thread) => {
    const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
    return {
      ...thread,
      lastVisitedAt: resolveThreadLastVisitedAt(thread.lastVisitedAt, visitedLocally[key]),
    };
  });
}
