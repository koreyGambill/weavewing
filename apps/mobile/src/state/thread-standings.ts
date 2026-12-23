import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import { createThreadStandingAtoms } from "@weave/client-runtime/state/thread-standings";
import type { EnvironmentId, ThreadId } from "@weave/contracts";

import {
  groupProjectionsAtom,
  liveShellEnvironmentIdsAtom,
  useLiveShellEnvironments,
} from "./groups";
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

/** Whether the thread's computer can be reached, and whether its threads' goals are known. */
export function useThreadKnowledge({ environmentId }: ThreadIdentity) {
  return {
    live: useLiveShellEnvironments().has(environmentId),
    goalsKnown: useAtomValue(threadStandings.goalsKnownAtom(environmentId)),
  };
}

/** The open goals the thread works on, which say whether it is blocked or paused. */
export function useOpenGoals({ environmentId, id }: ThreadIdentity) {
  return useAtomValue(threadStandings.openGoalsAtom(scopeThreadRef(environmentId, id)));
}
