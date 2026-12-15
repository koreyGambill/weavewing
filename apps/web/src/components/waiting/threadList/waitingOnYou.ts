import { useAtomValue } from "@effect/atom-react";
import { threadRaisedHandWhileSnoozed } from "@weave/client-runtime/state/thread-settled";
import { Atom } from "effect/reactivity";

import { useEnvironments } from "../../../state/environments";
import { waitingCardsEnvironmentIdsAtom } from "../../../state/threadQuestions";
import { environmentThreadShells } from "../../../state/threads";
import { useSnoozeWakeClock } from "../../Sidebar.logic";
import {
  machineLabels,
  selectWaitingThreads,
  sameWaitingThreads,
  splitSnoozedWaitingThreads,
} from "./waitingThreads.logic";

/**
 * Threads waiting on the user, from the shells the thread list already streams. It reads the
 * quiet shells, so a running agent's ticks do not recompute it, and keeps its last value while
 * nothing it shows has changed. Snoozed threads stay in; readers split them out at their clock.
 */
export const waitingThreadsAtom = Atom.make((get) => {
  const next = selectWaitingThreads(
    get(environmentThreadShells.quietThreadShellsAtom).map((shell) =>
      shell.snoozedUntil != null && threadRaisedHandWhileSnoozed(shell)
        ? { ...shell, snoozedUntil: null }
        : shell,
    ),
    get(waitingCardsEnvironmentIdsAtom),
  );
  const previous = get.self<typeof next>();
  return previous._tag === "Some" && sameWaitingThreads(previous.value, next)
    ? previous.value
    : next;
}).pipe(Atom.withLabel("web-waiting-threads"));

/**
 * What the "Waiting on you" row shows: the awake threads it counts, apart the snoozed ones it
 * lists only on request, and whether it shows at all. The clock moves only when a listed snooze
 * ends, so a woken thread returns on time without a ticking clock.
 */
export function useWaitingOnYou() {
  const all = useAtomValue(waitingThreadsAtom);
  const enabled = useAtomValue(waitingCardsEnvironmentIdsAtom);
  const clockMs = useSnoozeWakeClock([...all.waiting, ...all.onAgent]);
  const { awake, snoozed } = splitSnoozedWaitingThreads(all, new Date(clockMs).toISOString());
  return {
    threads: awake,
    snoozed,
    visible: all.waiting.length > 0 || all.onAgent.length > 0,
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
