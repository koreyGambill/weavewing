import { createEnvironmentRpcQueryAtomFamily } from "@t3tools/client-runtime/state/runtime";
import {
  WS_METHODS,
  type ScopedThreadRef,
  type ThreadContextGetInput,
  type ThreadInsightsGetInput,
} from "@t3tools/contracts";

import { connectionAtomRuntime } from "../connection/runtime";
import { useReadScopedQuery } from "./read-scoped-query";

const readThreadInsights = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "mobile:thread-insights",
  tag: WS_METHODS.threadInsightsGet,
  staleTimeMs: 0,
  idleTtlMs: 0,
});

const readThreadDefaultContext = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "mobile:thread-default-context",
  tag: WS_METHODS.threadDefaultContextGet,
  staleTimeMs: 0,
  idleTtlMs: 0,
});

const readThreadContext = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "mobile:thread-context",
  tag: WS_METHODS.threadContextGet,
  staleTimeMs: 0,
  idleTtlMs: 0,
});

/** A thread's file and skill loads and token usage for one run selection, read while mounted. */
export function useThreadInsights(
  ref: ScopedThreadRef,
  selection: Omit<ThreadInsightsGetInput, "threadId">,
) {
  return useReadScopedQuery(ref.environmentId, () =>
    readThreadInsights({
      environmentId: ref.environmentId,
      input: { threadId: ref.threadId, ...selection },
    }),
  );
}

/** One page of a thread's per-run context records, newest first, read while mounted. */
export function useThreadContext(
  ref: ScopedThreadRef,
  page: Omit<ThreadContextGetInput, "threadId">,
) {
  return useReadScopedQuery(ref.environmentId, () =>
    readThreadContext({
      environmentId: ref.environmentId,
      input: { threadId: ref.threadId, ...page },
    }),
  );
}

/** What a saved thread's provider is expected to load before a message, read while mounted. */
export function useThreadDefaultContext(ref: ScopedThreadRef) {
  return useReadScopedQuery(ref.environmentId, () =>
    readThreadDefaultContext({
      environmentId: ref.environmentId,
      input: { threadId: ref.threadId },
    }),
  );
}
