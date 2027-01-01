import type { EnvironmentId, ProjectId, ThreadId } from "@weave/contracts";

import { orchestrationEnvironment } from "./orchestration";
import { useAtomQueryRunner } from "./use-atom-query-runner";

/**
 * Asks each computer what a deletion would erase, as only it knows archived threads and every fork.
 * Null when one doesn't answer.
 */
export function useDeletionPreview() {
  const ask = useAtomQueryRunner(orchestrationEnvironment.deletionPreview, {
    reportFailure: false,
  });
  return async (
    targets: ReadonlyArray<{
      readonly environmentId: EnvironmentId;
      readonly input:
        | { readonly projectId: ProjectId }
        | { readonly threadIds: ReadonlyArray<ThreadId> };
    }>,
  ) => {
    const answers = await Promise.all(targets.map((target) => ask(target)));
    const known = answers.flatMap((answer) => (answer._tag === "Success" ? [answer.value] : []));
    if (known.length < answers.length) return null;
    return {
      threadCount: known.reduce((sum, { threadCount }) => sum + threadCount, 0),
      hasForks: known.some(({ hasForks }) => hasForks),
      hasSideChats: known.some(({ hasSideChats }) => hasSideChats),
      /** What each computer calls the threads it answered for, in the order of the targets. */
      confirmed: known.map(({ confirmed }) => confirmed),
    };
  };
}
