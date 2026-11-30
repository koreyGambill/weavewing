import { useAtomValue } from "@effect/atom-react";
import { parseThreadKey, threadKey } from "@t3tools/client-runtime/state/entities";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import { EMPTY_ENVIRONMENT_THREAD_STATE } from "@t3tools/client-runtime/state/threads";
import { AuthOrchestrationReadScope, WS_METHODS, type ScopedThreadRef } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";
import { useEnvironmentQuery } from "./query";
import { environmentSession, useEnvironmentScope, useEnvironmentScopeDenied } from "./session";
import { environmentThreads } from "./threads";

const answersRevision = Atom.family((key: string) => {
  const { environmentId, threadId } = parseThreadKey(key);
  return Atom.map(environmentThreads.stateAtom(environmentId, threadId), (result) => {
    const state = AsyncResult.getOrElse(result, () => EMPTY_ENVIRONMENT_THREAD_STATE);
    return Option.getOrUndefined(state.data)?.thread.trackedAnswersRevision;
  });
});

const readThreadAsks = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "mobile:answer:read",
  tag: WS_METHODS.threadAsksRead,
  staleTimeMs: 0,
  idleTtlMs: 0,
  refreshTrigger: ({ environmentId, input }) =>
    "threadId" in input
      ? answersRevision(threadKey({ environmentId, threadId: input.threadId }))
      : undefined,
});

export function useTrackedAnswers(ref: ScopedThreadRef, hasWaitingAnswers: boolean) {
  const revision = useAtomValue(answersRevision(threadKey(ref)));
  const canRead = useEnvironmentScope(ref.environmentId, AuthOrchestrationReadScope);
  const sessionUnknown = useAtomValue(
    environmentSession.sessionStateAtom(ref.environmentId),
    (result) => result._tag === "Initial",
  );
  const query = useEnvironmentQuery(
    canRead && (revision !== undefined || hasWaitingAnswers)
      ? readThreadAsks({ environmentId: ref.environmentId, input: { threadId: ref.threadId } })
      : null,
  );
  // The read scope may still be granted, so the read has not been ruled out yet.
  return !canRead && sessionUnknown ? { ...query, isPending: true } : query;
}

export const threadUpdateAsk = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "mobile:answer:update",
  tag: WS_METHODS.threadUpdateAsk,
});

const readArtifact = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "mobile:answer:artifact",
  tag: WS_METHODS.threadArtifactRead,
  staleTimeMs: 0,
  idleTtlMs: 0,
});

/**
 * The latest version of the artifact an answer points to, read from the answer's own thread only
 * while the caller is mounted and the device may read the thread. `denied` once the host has
 * answered without the read scope.
 */
export function useAnswerArtifact(ref: ScopedThreadRef, artifactId: string) {
  const canRead = useEnvironmentScope(ref.environmentId, AuthOrchestrationReadScope);
  const denied = useEnvironmentScopeDenied(ref.environmentId, AuthOrchestrationReadScope);
  const session = useEnvironmentQuery(
    !canRead && !denied ? environmentSession.sessionStateAtom(ref.environmentId) : null,
  );
  const query = useEnvironmentQuery(
    canRead
      ? readArtifact({
          environmentId: ref.environmentId,
          input: { threadId: ref.threadId, id: artifactId },
        })
      : null,
  );
  return {
    ...query,
    error: query.error ?? session.error,
    isPending: query.isPending || session.isPending,
    refresh: canRead ? query.refresh : session.refresh,
    denied,
  };
}
