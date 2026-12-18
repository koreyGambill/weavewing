import { useAtomValue } from "@effect/atom-react";
import { parseThreadKey, threadKey } from "@weave/client-runtime/state/entities";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "@weave/client-runtime/state/runtime";
import { EMPTY_ENVIRONMENT_THREAD_STATE } from "@weave/client-runtime/state/threads";
import { AuthOrchestrationReadScope, WS_METHODS, type ScopedThreadRef } from "@weave/contracts";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";
import { useEnvironmentQuery } from "./query";
import { useReadScopedQuery } from "./read-scoped-query";
import { sessionStateAtomFor, useEnvironmentScope } from "./session";
import { environmentThreads } from "./threads";

const answersRevision = Atom.family((key: string) => {
  const { environmentId, threadId } = parseThreadKey(key);
  return Atom.map(environmentThreads.stateAtom(environmentId, threadId), (result) => {
    const state = AsyncResult.getOrElse(result, () => EMPTY_ENVIRONMENT_THREAD_STATE);
    return Option.getOrUndefined(state.data)?.thread.trackedAnswersRevision;
  });
});
const noAnswersRevision = Atom.make(undefined);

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

export function useTrackedAnswers(ref: ScopedThreadRef | null, hasWaitingAnswers: boolean) {
  const revision = useAtomValue(ref === null ? noAnswersRevision : answersRevision(threadKey(ref)));
  const environmentId = ref?.environmentId ?? null;
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const sessionUnknown = useAtomValue(
    sessionStateAtomFor(environmentId),
    (result) => result._tag === "Initial",
  );
  const query = useEnvironmentQuery(
    ref !== null && canRead && (revision !== undefined || hasWaitingAnswers)
      ? readThreadAsks({ environmentId: ref.environmentId, input: { threadId: ref.threadId } })
      : null,
  );
  // The read scope may still be granted, so the read has not been ruled out yet.
  return ref !== null && !canRead && sessionUnknown ? { ...query, isPending: true } : query;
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
 * One version of the artifact an answer points to, or its latest when `version` is undefined, read
 * from the answer's own thread only while the caller is mounted and the device may read the
 * thread. `denied` once the host has answered without the read scope.
 */
export function useAnswerArtifact(
  ref: ScopedThreadRef,
  artifactId: string,
  version: number | undefined,
) {
  return useReadScopedQuery(ref.environmentId, () =>
    readArtifact({
      environmentId: ref.environmentId,
      input: {
        threadId: ref.threadId,
        id: artifactId,
        ...(version === undefined ? {} : { version }),
      },
    }),
  );
}
