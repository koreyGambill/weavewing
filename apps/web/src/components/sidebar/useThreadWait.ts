import { scopeThreadRef, scopedThreadKey } from "@weave/client-runtime/environment";
import {
  presentThreadWait,
  threadWaitThreadIds,
  type ThreadWaitPresentation,
  type ThreadWaitTitleLookup,
} from "@weave/client-runtime/state/thread-execution";

import { useThreadTitles } from "../../state/entities";
import type { SidebarThreadSummary } from "../../types";

/** Titles of the threads a waiting thread waits on, from shells this client holds. */
export function useThreadWaitTitles(thread: SidebarThreadSummary): ThreadWaitTitleLookup {
  const titles = useThreadTitles(
    threadWaitThreadIds(thread).map((threadId) => scopeThreadRef(thread.environmentId, threadId)),
  );
  return (threadId) => titles.get(scopedThreadKey(scopeThreadRef(thread.environmentId, threadId)));
}

/** What the thread waits on, naming the awaited threads this client holds. */
export function useThreadWait(thread: SidebarThreadSummary): ThreadWaitPresentation | null {
  return presentThreadWait(thread, useThreadWaitTitles(thread));
}
