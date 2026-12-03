import {
  INITIAL_DEFAULT_CONTEXT_REFRESH_STATE,
  nextDefaultContextRefreshState,
  type DefaultContextRefreshState,
} from "@t3tools/client-runtime/state/context-window";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { createEnvironmentRpcQueryAtomFamily } from "@t3tools/client-runtime/state/runtime";
import {
  WS_METHODS,
  type ScopedThreadRef,
  type ThreadContextGetInput,
  type ThreadInsightsGetInput,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";
import { useReadScopedQuery } from "./read-scoped-query";
import { environmentThreadShells } from "./threads";

const readThreadInsights = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "mobile:thread-insights",
  tag: WS_METHODS.threadInsightsGet,
  staleTimeMs: 0,
  idleTtlMs: 0,
});

const defaultContextRefreshStateAtom = Atom.family((key: string) => {
  const ref = JSON.parse(key) as ScopedThreadRef;
  return Atom.make((get) =>
    nextDefaultContextRefreshState(
      get(environmentThreadShells.quietThreadShellAtom(ref)),
      Option.getOrElse(
        get.self<DefaultContextRefreshState>(),
        () => INITIAL_DEFAULT_CONTEXT_REFRESH_STATE,
      ),
    ),
  ).pipe(
    Atom.setIdleTTL(0),
    Atom.withLabel(`mobile-thread-default-context:refresh-state:${threadKey(ref)}`),
  );
});

const defaultContextSignalAtom = Atom.family((key: string) => {
  const ref = JSON.parse(key) as ScopedThreadRef;
  return Atom.make((get) => get(defaultContextRefreshStateAtom(key)).signal).pipe(
    Atom.setIdleTTL(0),
    Atom.withLabel(`mobile-thread-default-context:signal:${threadKey(ref)}`),
  );
});

const readThreadDefaultContext = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "mobile:thread-default-context",
  tag: WS_METHODS.threadDefaultContextGet,
  staleTimeMs: 0,
  idleTtlMs: 0,
  refreshTrigger: ({ environmentId, input }) =>
    input.draft !== undefined
      ? undefined
      : defaultContextSignalAtom(JSON.stringify({ environmentId, threadId: input.threadId })),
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
