import { AuthOrchestrationReadScope, type Decision, type ScopedThreadRef } from "@weave/contracts";

import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { decisionsList } from "./decisionState";

const NONE: ReadonlyArray<Decision> = [];

/**
 * The decisions a thread recorded that await the user's confirmation. It shares the thread's list
 * read with the chat's decision cards, so it reaches decisions recorded in history not loaded.
 */
export function useAwaitingDecisions(threadRef: ScopedThreadRef | null): ReadonlyArray<Decision> {
  const environmentId = threadRef?.environmentId ?? null;
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const query = useEnvironmentQuery(
    threadRef !== null && canRead
      ? decisionsList({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId },
        })
      : null,
  );
  const decisions = query.data?.decisions;
  if (decisions === undefined) return NONE;
  const awaiting = decisions.filter(({ state }) => state === "awaiting");
  return awaiting.length === 0 ? NONE : awaiting;
}
