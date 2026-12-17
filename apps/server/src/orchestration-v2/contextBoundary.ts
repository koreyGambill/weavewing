import type { OrchestrationV2AppThread, OrchestrationV2Run } from "@weave/contracts";

import { cancelledBeforeStart } from "./RestartBackgroundNote.ts";

/**
 * Earliest run ordinal eligible for the current provider conversation: the run after a rewind
 * point, or the latest fresh session that started. A fresh-session schedule run starts a side
 * conversation, so it moves no boundary. Imported chat has no run and counts as ordinal 0, so it
 * is eligible only while the boundary is 0.
 */
export function contextBoundaryOrdinal(input: {
  readonly thread: Pick<OrchestrationV2AppThread, "contextRewind">;
  readonly runs: ReadonlyArray<
    Pick<
      OrchestrationV2Run,
      | "ordinal"
      | "freshContext"
      | "status"
      | "startedAt"
      | "restartContinuationOfRunId"
      | "userMessageId"
    >
  >;
  readonly isScheduledFreshRun: (
    run: Pick<OrchestrationV2Run, "freshContext" | "userMessageId">,
  ) => boolean;
}): number {
  let boundary =
    input.thread.contextRewind === undefined ? 0 : input.thread.contextRewind.runOrdinal + 1;
  for (const run of input.runs) {
    if (
      run.freshContext === true &&
      run.status !== "queued" &&
      !cancelledBeforeStart(run) &&
      run.ordinal > boundary &&
      !input.isScheduledFreshRun(run)
    ) {
      boundary = run.ordinal;
    }
  }
  return boundary;
}
