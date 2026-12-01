import { createEnvironmentRpcQueryAtomFamily } from "@t3tools/client-runtime/state/runtime";
import { WS_METHODS, type ScopedThreadRef } from "@t3tools/contracts";

import { connectionAtomRuntime } from "../connection/runtime";
import { useReadScopedQuery } from "./read-scoped-query";

const listArtifacts = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "mobile:thread-index:artifacts",
  tag: WS_METHODS.threadArtifactList,
  staleTimeMs: 0,
  idleTtlMs: 0,
});

const getMarks = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "mobile:thread-index:links",
  tag: WS_METHODS.threadMarksGet,
  staleTimeMs: 0,
  idleTtlMs: 0,
});

/** The thread's artifacts, newest version of each, read while the caller is mounted. */
export function useThreadArtifactList(ref: ScopedThreadRef) {
  return useReadScopedQuery(ref.environmentId, () =>
    listArtifacts({ environmentId: ref.environmentId, input: { threadId: ref.threadId } }),
  );
}

/** The links the thread's conversation recorded, read while the caller is mounted. */
export function useThreadLinkMarks(ref: ScopedThreadRef) {
  return useReadScopedQuery(ref.environmentId, () =>
    getMarks({ environmentId: ref.environmentId, input: { threadId: ref.threadId } }),
  );
}
