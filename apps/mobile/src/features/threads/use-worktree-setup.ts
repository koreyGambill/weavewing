import type {
  EnvironmentId,
  OrchestrationV2Run,
  ThreadId,
  WorktreeSetupSnapshot,
} from "@weave/contracts";
import {
  resolveVisibleWorktreeSetup,
  worktreeSetupEndMissed,
} from "@weave/client-runtime/worktree-setup";
import { useState } from "react";
import { useEnvironmentQuery } from "../../state/query";
import { vcsEnvironment } from "../../state/vcs";
import { resolveWorktreeSetupSnapshot } from "./worktree-setup-state";

export function useWorktreeSetup(input: {
  environmentId: EnvironmentId | null;
  threadId: ThreadId | null;
  preparing: boolean;
  runs: ReadonlyArray<Pick<OrchestrationV2Run, "startedAt" | "status" | "workspacePreparation">>;
  followUpSent: boolean;
}) {
  const key = JSON.stringify([input.environmentId, input.threadId]);
  const [held, setHeld] = useState<{ key: string; snapshot: WorktreeSetupSnapshot } | null>(null);
  const live = held?.key === key ? held.snapshot : null;
  const query = useEnvironmentQuery(
    input.environmentId &&
      input.threadId &&
      (live?.phase === "running" || (!live && input.preparing))
      ? vcsEnvironment.worktreeSetup({
          environmentId: input.environmentId,
          input: { threadId: input.threadId },
        })
      : null,
  );
  const newest = resolveWorktreeSetupSnapshot(input.threadId, query.data, live);
  const snapshot = newest && worktreeSetupEndMissed(newest, input.runs) ? null : newest;
  // Hold the newest snapshot so it survives the subscription closing once setup stops running.
  // Set during render so each emission commits once; the resolver returns `live` by identity
  // on the next pass, which ends the update. One whose end was missed is dropped, because a
  // restarted server counts its updates from zero again and Retry's would look older.
  if (snapshot !== live) setHeld(snapshot && { key, snapshot });
  return {
    snapshot,
    visible: resolveVisibleWorktreeSetup({
      live: snapshot,
      recorded: null,
      runs: input.runs,
      followUpSent: input.followUpSent,
    }),
  };
}
