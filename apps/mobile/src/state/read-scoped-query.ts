import { AuthOrchestrationReadScope, type EnvironmentId } from "@t3tools/contracts";
import type { AsyncResult, Atom } from "effect/reactivity";

import { useEnvironmentQuery } from "./query";
import { environmentSession, useEnvironmentScope, useEnvironmentScopeDenied } from "./session";

/**
 * Runs an orchestration read only while the device holds the read scope. Until the session says
 * whether it does, the view is pending and `refresh` retries the session; `denied` is true once
 * the host has answered without the scope.
 *
 * ```ts
 * useReadScopedQuery(ref.environmentId, () => listArtifacts({ environmentId, input }));
 * ```
 */
export function useReadScopedQuery<A, E>(
  environmentId: EnvironmentId,
  query: () => Atom.Atom<AsyncResult.AsyncResult<A, E>>,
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
