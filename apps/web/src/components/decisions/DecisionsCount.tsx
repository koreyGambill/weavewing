import { useThreadShell } from "../../state/entities";
import { ViewCount, type ViewCountProps } from "../../views/ViewCount";

/**
 * What awaits the user in the rail thread's Decisions: its decisions awaiting confirmation and
 * its thread record proposals, from the thread's summary, even while Decisions is closed.
 */
export function DecisionsCount({ target, mark }: ViewCountProps) {
  const shell = useThreadShell(target.threadRef);
  const count = (shell?.recordDraftCount ?? 0) + (shell?.pendingDecisionCount ?? 0);
  return count === 0 ? null : <ViewCount mark={mark}>{count}</ViewCount>;
}
