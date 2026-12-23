import { scopedThreadKey, scopeThreadRef } from "@weave/client-runtime/environment";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/models";

import { hasUnseenCompletion, resolveThreadLastVisitedAt } from "../../components/Sidebar.logic";
import { useUiStateStore } from "../../uiStateStore";

/** The threads whose last turn ended since the user opened them, as the sidebar counts them. */
export function useUnreadThreadKeys(
  threads: ReadonlyArray<EnvironmentThreadShell>,
): ReadonlySet<string> {
  const visitedLocally = useUiStateStore((state) => state.threadLastVisitedAtById);
  return new Set(
    threads.flatMap((thread) => {
      const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
      const lastVisitedAt = resolveThreadLastVisitedAt(thread.lastVisitedAt, visitedLocally[key]);
      return hasUnseenCompletion({ ...thread, lastVisitedAt }) ? [key] : [];
    }),
  );
}
