import {
  INITIAL_DEFAULT_CONTEXT_REFRESH_STATE,
  nextDefaultContextRefreshState,
  type DefaultContextRefreshState,
} from "@weave/client-runtime/state/context-window";
import { WS_METHODS, type EnvironmentId, type ThreadId } from "@weave/contracts";
import { createEnvironmentRpcQueryAtomFamily } from "@weave/client-runtime/state/runtime";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";
import { subtreeRunSignal } from "../components/threadTimeline.logic";
import { connectionAtomRuntime } from "../connection/runtime";
import { environmentThreadShells } from "./threads";

export const threadInsightsGet = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "threadInsights:get",
  tag: WS_METHODS.threadInsightsGet,
  staleTimeMs: 0,
  idleTtlMs: 0,
});

export const threadChatReplayGet = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "threadInsights:chat-replay",
  tag: WS_METHODS.threadChatReplayGet,
  staleTimeMs: 10_000,
  idleTtlMs: 0,
});
export const threadContextGet = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "threadInsights:context",
  tag: WS_METHODS.threadContextGet,
  staleTimeMs: 30_000,
  idleTtlMs: 0,
});

const defaultContextRefreshStateAtom = Atom.family((key: string) => {
  const [environmentId, threadId] = JSON.parse(key) as [EnvironmentId, ThreadId];
  return Atom.make((get) =>
    nextDefaultContextRefreshState(
      get(environmentThreadShells.quietThreadShellAtom({ environmentId, threadId })),
      Option.getOrElse(
        get.self<DefaultContextRefreshState>(),
        () => INITIAL_DEFAULT_CONTEXT_REFRESH_STATE,
      ),
    ),
  ).pipe(Atom.setIdleTTL(0), Atom.withLabel(`threadInsights:default-context-refresh-state:${key}`));
});

const defaultContextSignalAtom = Atom.family((key: string) =>
  Atom.make((get) => get(defaultContextRefreshStateAtom(key)).signal).pipe(
    Atom.setIdleTTL(0),
    Atom.withLabel(`threadInsights:default-context-signal:${key}`),
  ),
);

export const threadDefaultContextGet = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "threadInsights:defaultContext",
  tag: WS_METHODS.threadDefaultContextGet,
  staleTimeMs: 0,
  idleTtlMs: 0,
  refreshTrigger: ({ environmentId, input }) =>
    input.draft !== undefined
      ? undefined
      : defaultContextSignalAtom(JSON.stringify([environmentId, input.threadId])),
});

export const threadDefaultContextItem = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "threadInsights:defaultContextItem",
  tag: WS_METHODS.threadDefaultContextItem,
  staleTimeMs: 30_000,
  idleTtlMs: 0,
});

/** Changes when a run starts or ends in a thread or below it. The key is both ids as JSON. */
export const subtreeRunSignalAtom = Atom.family((key: string) => {
  const [environmentId, threadId] = JSON.parse(key) as [EnvironmentId, string];
  return Atom.make((get) =>
    subtreeRunSignal(threadId, get(environmentThreadShells.environmentThreadsAtom(environmentId))),
  ).pipe(Atom.withLabel(`threadInsights:timeline-signal:${key}`));
});

export const threadTimelineGet = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "threadInsights:timeline",
  tag: WS_METHODS.threadTimelineGet,
  staleTimeMs: 0,
  idleTtlMs: 0,
  refreshTrigger: ({ environmentId, input }) =>
    subtreeRunSignalAtom(JSON.stringify([environmentId, input.threadId])),
});

const userTurnSignalAtom = Atom.family((key: string) => {
  const [environmentId, threadId] = JSON.parse(key) as [EnvironmentId, ThreadId];
  return Atom.make((get) => {
    const shell = get(environmentThreadShells.threadShellAtom({ environmentId, threadId }));
    return shell?.latestUserAuthoredMessageAt ?? shell?.latestUserMessageAt ?? null;
  }).pipe(Atom.withLabel(`threadInsights:user-turn-signal:${key}`));
});

/** The turn rail's own turns beyond the loaded window; refetched only when the user sends one. */
export const threadUserTurnsGet = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "threadInsights:userTurns",
  tag: WS_METHODS.threadUserTurnsGet,
  staleTimeMs: 0,
  idleTtlMs: 0,
  refreshTrigger: ({ environmentId, input }) =>
    userTurnSignalAtom(JSON.stringify([environmentId, input.threadId])),
});
