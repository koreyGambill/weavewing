import { combineDeletionPreviews } from "@weave/client-runtime/state/thread-deletion-text";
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
    return combineDeletionPreviews(
      answers.map((answer, index) => ({
        environmentId: targets[index]!.environmentId,
        preview: answer._tag === "Success" ? answer.value : null,
      })),
    );
  };
}
