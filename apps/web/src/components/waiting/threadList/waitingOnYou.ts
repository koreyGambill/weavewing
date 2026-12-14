import { useAtomValue } from "@effect/atom-react";
import { parseScopedThreadKey, scopedThreadKey } from "@weave/client-runtime/environment";
import {
  waitingAttentionTotals,
  type WaitingAttentionTotals,
} from "@weave/client-runtime/waiting-attention";
import type { ScopedThreadRef } from "@weave/contracts";
import { Atom } from "effect/reactivity";

import { useEnvironments } from "../../../state/environments";
import { waitingCardsEnvironmentIdsAtom } from "../../../state/threadQuestions";
import { environmentThreadShells } from "../../../state/threads";
import {
  machineLabels,
  selectWaitingThreads,
  sameWaitingThreads,
  withArchivedCurrent,
  type WaitingThreads,
} from "./waitingThreads.logic";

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

/**
 * The Waiting strip's two numbers for one current thread, from the quiet shells, keeping its last
 * value while neither number changed so the chat re-renders only when one does.
 */
const waitingAttentionAtom = Atom.family((currentKey: string) =>
  Atom.make((get): WaitingAttentionTotals => {
    const next = waitingAttentionTotals(get(environmentThreadShells.quietThreadShellsAtom), {
      waitingCardsEnvironmentIds: get(waitingCardsEnvironmentIdsAtom),
      current: currentKey === "" ? null : parseScopedThreadKey(currentKey),
    });
    const previous = get.self<WaitingAttentionTotals>();
    return previous._tag === "Some" &&
      previous.value.thisThread === next.thisThread &&
      previous.value.allThreads === next.allThreads &&
      previous.value.threads === next.threads
      ? previous.value
      : next;
  }).pipe(Atom.withLabel("web-waiting-attention")),
);

export function useWaitingAttention(threadRef: ScopedThreadRef | null): WaitingAttentionTotals {
  return useAtomValue(waitingAttentionAtom(threadRef === null ? "" : scopedThreadKey(threadRef)));
}

/** Every thread's waiting list as the strip of one current thread opens it. */
const waitingThreadsFromAtom = Atom.family((currentKey: string) =>
  Atom.make((get) => {
    const threads = get(waitingThreadsAtom);
    const current = currentKey === "" ? null : parseScopedThreadKey(currentKey);
    if (current === null) return threads;
    return withArchivedCurrent(
      threads,
      get(environmentThreadShells.quietThreadShellAtom(current)),
      get(waitingCardsEnvironmentIdsAtom),
    );
  }).pipe(Atom.withLabel("web-waiting-threads-from")),
);

export function useWaitingThreadsFrom(threadRef: ScopedThreadRef | null): WaitingThreads {
  return useAtomValue(waitingThreadsFromAtom(threadRef === null ? "" : scopedThreadKey(threadRef)));
}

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

/**
 * Names of enabled machines that are offline, whose threads count from their last known shells.
 * A disabled machine's threads are not listed or counted at all, so it is not named.
 */
export function useOfflineMachines(): ReadonlyArray<string> {
  const { environments } = useEnvironments();
  return environments
    .filter(
      (environment) => environment.entry.enabled && environment.connection.phase !== "connected",
    )
    .map((environment) => environment.label);
}
