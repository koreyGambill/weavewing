import { scopeThreadRef } from "@weave/client-runtime/environment";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/shell";
import {
  presentThreadWait,
  threadWaitThreadIds,
} from "@weave/client-runtime/state/thread-execution";

import { useQuietThreadShell } from "../../state/entities";
import type { ThreadListV2Status } from "./threadListV2";

/**
 * What a waiting row waits on, for its accessible label. Only the first awaited thread is looked
 * up by title; the rest fall back to their task's own text.
 */
export function useThreadWaitDetail(
  thread: EnvironmentThreadShell,
  status: ThreadListV2Status,
): string | null {
  const [firstThreadId] = status === "waiting" ? threadWaitThreadIds(thread) : [];
  const first = useQuietThreadShell(
    firstThreadId === undefined ? null : scopeThreadRef(thread.environmentId, firstThreadId),
  );
  if (status !== "waiting") return null;
  return (
    presentThreadWait(thread, (threadId) => (threadId === firstThreadId ? first?.title : null))
      ?.detail ?? null
  );
}
