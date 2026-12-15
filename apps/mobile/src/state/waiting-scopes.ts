import {
  waitingAttentionTotals,
  type WaitingAttentionTotals,
} from "@weave/client-runtime/waiting-attention";
import type { EnvironmentId } from "@weave/contracts";
import { Atom } from "effect/reactivity";

import {
  offlineEnvironmentLabels,
  waitingMachineLabels,
  waitingThreadRows,
} from "../features/threads/waiting/waitingStrip.logic";
import { serverEnvironment } from "./server";
import { environmentThreadShells } from "./threads";
import { workspaceConnections } from "./workspace";

const sameStrings = (a: ReadonlyArray<string>, b: ReadonlyArray<string>) =>
  a.length === b.length && a.every((value, index) => value === b[index]);

/** Connected-or-not enabled environments whose server has waiting cards on. */
export const waitingCardsEnvironmentIdsAtom = Atom.make((get) => {
  const next = get(workspaceConnections.environmentsAtom)
    .filter(
      ({ environmentId, isEnabled }) =>
        isEnabled && get(serverEnvironment.settingsValueAtom(environmentId))?.waitingCardsEnabled,
    )
    .map(({ environmentId }) => environmentId);
  const previous = get.self<ReadonlyArray<EnvironmentId>>();
  return previous._tag === "Some" && sameStrings(previous.value, next) ? previous.value : next;
}).pipe(Atom.withLabel("mobile:waiting-cards-environment-ids"));

/** Enabled machines that are offline, whose threads count from their last known shells. */
export const offlineEnvironmentsAtom = Atom.make((get) => {
  const next = offlineEnvironmentLabels(get(workspaceConnections.environmentsAtom));
  const previous = get.self<ReadonlyArray<string>>();
  return previous._tag === "Some" && sameStrings(previous.value, next) ? previous.value : next;
}).pipe(Atom.withLabel("mobile:waiting-offline-environments"));

/** Machine names for waiting thread rows, or null while only one machine is enabled. */
export const waitingMachineLabelsAtom = Atom.make((get) => {
  const next = waitingMachineLabels(get(workspaceConnections.environmentsAtom));
  const previous = get.self<ReadonlyMap<EnvironmentId, string> | null>();
  return previous._tag === "Some" &&
    previous.value !== null &&
    next !== null &&
    previous.value.size === next.size &&
    [...next].every(([id, label]) => previous.value!.get(id) === label)
    ? previous.value
    : next;
}).pipe(Atom.withLabel("mobile:waiting-machine-labels"));

/**
 * What waits on the user across every thread, from the quiet shells the client already streams.
 * It keeps its last value while the numbers hold, so shell changes that leave them alone do not
 * re-render the thread list's entry.
 */
export const waitingEverywhereTotalsAtom = Atom.make((get) => {
  const next = waitingAttentionTotals(get(environmentThreadShells.quietThreadShellsAtom), {
    waitingCardsEnvironmentIds: get(waitingCardsEnvironmentIdsAtom),
    current: null,
  });
  const previous = get.self<WaitingAttentionTotals>();
  return previous._tag === "Some" &&
    previous.value.allThreads === next.allThreads &&
    previous.value.threads === next.threads
    ? previous.value
    : next;
}).pipe(Atom.withLabel("mobile:waiting-everywhere-totals"));

/** The threads with something waiting on the user, read only while their sheet is open. */
export const waitingThreadRowsAtom = Atom.make((get) =>
  waitingThreadRows(get(environmentThreadShells.quietThreadShellsAtom), {
    waitingCardsEnvironmentIds: get(waitingCardsEnvironmentIdsAtom),
  }),
).pipe(Atom.withLabel("mobile:waiting-thread-rows"));
