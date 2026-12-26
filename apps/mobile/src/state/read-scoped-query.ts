import { AuthOrchestrationReadScope, type EnvironmentId } from "@weave/contracts";
import type { AsyncResult, Atom } from "effect/reactivity";

import { useEnvironmentQuery } from "./query";
import { environmentSession, useEnvironmentScope, useEnvironmentScopeDenied } from "./session";

/** Before read access is confirmed, refresh retries the session lookup. */
export function useReadScopedQuery<A, E>(
  environmentId: EnvironmentId,
  query: () => Atom.Atom<AsyncResult.AsyncResult<A, E>> | null,
) {
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const denied = useEnvironmentScopeDenied(environmentId, AuthOrchestrationReadScope);
  const session = useEnvironmentQuery(
    !canRead && !denied ? environmentSession.sessionStateAtom(environmentId) : null,
  );
  const read = useEnvironmentQuery(canRead ? query() : null);
  return {
    ...read,
    error: read.error ?? session.error,
    isPending: read.isPending || session.isPending,
    refresh: canRead ? read.refresh : session.refresh,
    denied,
  };
}
