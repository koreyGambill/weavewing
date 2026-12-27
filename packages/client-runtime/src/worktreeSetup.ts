import type { OrchestrationV2Run, WorktreeSetupSnapshot } from "@weave/contracts";

export function resolveVisibleWorktreeSetup(input: {
  live: WorktreeSetupSnapshot | null;
  recorded: WorktreeSetupSnapshot | null;
  runs: ReadonlyArray<Pick<OrchestrationV2Run, "startedAt">>;
  followUpSent: boolean;
}): WorktreeSetupSnapshot | null {
  const snapshot =
    input.live && (!input.recorded || input.live.sequence >= input.recorded.sequence)
      ? input.live
      : input.recorded;
  if (!snapshot) return null;
  if (snapshot.phase === "running") return snapshot;
  if (input.followUpSent) return null;
  if (snapshot.phase !== "done") return snapshot;
  if (!input.runs.some((run) => run.startedAt !== null)) return snapshot;
  return snapshot.stages.some((stage) => stage.status === "failed") ? snapshot : null;
}

/**
 * The newer of two updates about a thread's setups. A subscription can replay an older one, so the
 * count decides, but a restarted server counts from zero: a setup that began later is newer anyway.
 */
export function newestWorktreeSetup(
  latest: WorktreeSetupSnapshot | null,
  held: WorktreeSetupSnapshot | null,
): WorktreeSetupSnapshot | null {
  if (!latest || !held) return latest ?? held;
  const beganLater = Date.parse(latest.startedAt) - Date.parse(held.startedAt);
  if (beganLater !== 0) return beganLater > 0 ? latest : held;
  return latest.sequence >= held.sequence ? latest : held;
}

export function worktreeSetupAgentStarted(snapshot: WorktreeSetupSnapshot): boolean {
  return snapshot.stages.some((stage) => stage.id === "agent" && stage.status === "done");
}

/**
 * Whether a setup that still reads as running is over. The last update can be missed: a client may
 * stop listening when the run ends, and a restarted server sends none. The run then tells.
 */
export function worktreeSetupEndMissed(
  snapshot: WorktreeSetupSnapshot,
  runs: ReadonlyArray<Pick<OrchestrationV2Run, "status" | "workspacePreparation">>,
): boolean {
  if (snapshot.phase !== "running" || worktreeSetupAgentStarted(snapshot)) return false;
  const status = runs.findLast((run) => run.workspacePreparation !== undefined)?.status;
  return status === "failed" || status === "cancelled" || status === "interrupted";
}
