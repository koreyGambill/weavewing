import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import { createThreadStandingAtoms } from "@weave/client-runtime/state/thread-standings";
import type { EnvironmentId, ThreadId } from "@weave/contracts";
import { Atom } from "effect/reactivity";

import { groupProjectionsAtom, liveShellEnvironmentIdsAtom } from "./groups";
import { environmentThreadShells } from "./threads";
import { waitingCardsEnvironmentIdsAtom } from "./waiting-scopes";

const threadStandings = createThreadStandingAtoms({
  threadShellsAtom: environmentThreadShells.steadyThreadShellsAtom,
  liveEnvironmentIdsAtom: liveShellEnvironmentIdsAtom,
  projectionsAtom: groupProjectionsAtom,
  waitingCardsEnvironmentIdsAtom,
});

type ThreadIdentity = { readonly environmentId: EnvironmentId; readonly id: ThreadId };

/** What the thread and its helpers are doing now; undefined at rest. */
export function useThreadActivity({ environmentId, id }: ThreadIdentity) {
  return useAtomValue(threadStandings.activityAtom(scopeThreadRef(environmentId, id)));
}

/** The open goals the thread works on, which say whether it is blocked or paused. */
export function useOpenGoals({ environmentId, id }: ThreadIdentity) {
  return useAtomValue(threadStandings.openGoalsAtom(scopeThreadRef(environmentId, id)));
}

/** The arcs the thread is in, with how far each is. */
export function useThreadArcs({ environmentId, id }: ThreadIdentity) {
  return useAtomValue(threadStandings.arcsAtom(scopeThreadRef(environmentId, id)));
}

/** Every open arc by its key, and the computers whose arcs are known. */
export const useNamedArcs = () => ({
  arcs: useAtomValue(threadStandings.namedArcsAtom),
  answering: useAtomValue(threadStandings.answeringAtom),
});

const NO_ARC_KEYS = Atom.make((): ReadonlyMap<string, readonly string[]> => new Map());

/** The keys of each thread's open arcs; read only while something is filtered by them. */
export const useArcKeysByThread = (needed: boolean) =>
  useAtomValue(needed ? threadStandings.arcKeysByThreadAtom : NO_ARC_KEYS);
