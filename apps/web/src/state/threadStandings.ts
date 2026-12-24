import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import { createThreadStandingAtoms } from "@weave/client-runtime/state/thread-standings";
import type { ThreadActivity } from "@weave/client-runtime/thread-activity";
import type { EnvironmentId, ThreadId } from "@weave/contracts";
import { Atom } from "effect/reactivity";

import { sidebarGroupProjectionsAtom } from "./groups";
import { liveShellEnvironmentIdsAtom } from "./shell";
import { waitingCardsEnvironmentIdsAtom } from "./threadQuestions";
import { environmentThreadShells } from "./threads";

export const threadStandings = createThreadStandingAtoms({
  threadShellsAtom: environmentThreadShells.steadyThreadShellsAtom,
  liveEnvironmentIdsAtom: liveShellEnvironmentIdsAtom,
  projectionsAtom: sidebarGroupProjectionsAtom,
  waitingCardsEnvironmentIdsAtom,
});

type ThreadIdentity = { readonly environmentId: EnvironmentId; readonly id: ThreadId };

const NO_ACTIVITY_ATOM = Atom.make<ThreadActivity | undefined>(undefined);

/** What the thread and its helpers are doing now; undefined at rest. */
export function useThreadActivity(thread: ThreadIdentity | null | undefined) {
  return useAtomValue(
    thread
      ? threadStandings.activityAtom(scopeThreadRef(thread.environmentId, thread.id))
      : NO_ACTIVITY_ATOM,
  );
}

/** What these threads do now and the open goals they work on, by thread key. */
export function useStandingsAmong(threadKeys: readonly string[]) {
  return {
    activities: useAtomValue(threadStandings.activitiesAmong(threadKeys)),
    goals: useAtomValue(threadStandings.goalsAmong(threadKeys)),
  };
}

/** What the arcs with these keys ask of the user, for the folder that holds them. */
export function useAttentionAmong(arcKeys: readonly string[]) {
  return useAtomValue(threadStandings.attentionAmong(arcKeys));
}

/** What the arc asks of the user and what is blocked in it, counted the same on every surface. */
export function useArcAttention(environmentId: EnvironmentId, arcId: string) {
  return useAtomValue(threadStandings.arcAttentionAtom(environmentId, arcId));
}
