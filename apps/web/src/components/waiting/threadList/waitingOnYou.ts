import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";

import { useEnvironments } from "../../../state/environments";
import { waitingCardsEnvironmentIdsAtom } from "../../../state/threadQuestions";
import { environmentThreadShells } from "../../../state/threads";
import { machineLabels, selectWaitingThreads, sameWaitingThreads } from "./waitingThreads.logic";

/**
 * Threads waiting on the user, from the shells the thread list already streams. It reads the
 * quiet shells, so a running agent's ticks do not recompute it, and keeps its last value while
 * nothing it shows has changed.
 */
export const waitingThreadsAtom = Atom.make((get) => {
  const next = selectWaitingThreads(
    get(environmentThreadShells.quietThreadShellsAtom),
    get(waitingCardsEnvironmentIdsAtom),
  );
  const previous = get.self<typeof next>();
  return previous._tag === "Some" && sameWaitingThreads(previous.value, next)
    ? previous.value
    : next;
}).pipe(Atom.withLabel("web-waiting-threads"));

/** What the "Waiting on you" row shows, and whether it and its palette entry show at all. */
export function useWaitingOnYou() {
  const threads = useAtomValue(waitingThreadsAtom);
  const enabled = useAtomValue(waitingCardsEnvironmentIdsAtom);
  return {
    threads,
    visible: threads.waiting.length > 0 || threads.onAgent.length > 0,
    /** Machines with waiting cards on; none means the feature is off everywhere. */
    enabledCount: enabled.length,
  };
}

/** Labels enabled environments in the waiting thread list. */
export function useWaitingMachines() {
  const { environments } = useEnvironments();
  return machineLabels(
    environments.map((environment) => ({
      environmentId: environment.environmentId,
      label: environment.label,
      enabled: environment.entry.enabled,
      connected: environment.connection.phase === "connected",
    })),
  );
}
