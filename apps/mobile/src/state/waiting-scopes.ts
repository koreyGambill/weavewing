import { parseScopedThreadKey } from "@weave/client-runtime/environment";
import {
  waitingAttentionTotals,
  type WaitingAttentionTotals,
} from "@weave/client-runtime/waiting-attention";
import type { EnvironmentId } from "@weave/contracts";
import { Atom } from "effect/reactivity";

import {
  uncountedEnvironmentLabels,
  waitingThreadRows,
} from "../features/threads/waiting/waitingStrip.logic";
import { serverEnvironment } from "./server";
import { environmentThreadShells } from "./threads";
import { workspaceConnections } from "./workspace";

const sameStrings = (a: ReadonlyArray<string>, b: ReadonlyArray<string>) =>
  a.length === b.length && a.every((value, index) => value === b[index]);

/** Connected-or-not enabled environments whose server has waiting cards on. */
const waitingCardsEnvironmentIdsAtom = Atom.make((get) => {
  const next = get(workspaceConnections.environmentsAtom)
    .filter(
      ({ environmentId, isEnabled }) =>
        isEnabled && get(serverEnvironment.settingsValueAtom(environmentId))?.waitingCardsEnabled,
    )
    .map(({ environmentId }) => environmentId);
  const previous = get.self<ReadonlyArray<EnvironmentId>>();
  return previous._tag === "Some" && sameStrings(previous.value, next) ? previous.value : next;
}).pipe(Atom.withLabel("mobile:waiting-cards-environment-ids"));

/** Enabled machines that are not connected, so their threads are missing from All threads. */
export const uncountedEnvironmentsAtom = Atom.make((get) => {
  const next = uncountedEnvironmentLabels(get(workspaceConnections.environmentsAtom));
  const previous = get.self<ReadonlyArray<string>>();
  return previous._tag === "Some" && sameStrings(previous.value, next) ? previous.value : next;
}).pipe(Atom.withLabel("mobile:waiting-uncounted-environments"));

/**
 * The strip's This thread and All threads numbers for a thread key, from the quiet shells the
 * client already streams. It keeps its last value while the numbers hold, so shell changes that
 * leave them alone do not re-render the strip.
 */
export const waitingScopeTotalsAtom = Atom.family((threadKey: string) =>
  Atom.make((get) => {
    const next = waitingAttentionTotals(get(environmentThreadShells.quietThreadShellsAtom), {
      waitingCardsEnvironmentIds: get(waitingCardsEnvironmentIdsAtom),
      current: parseScopedThreadKey(threadKey),
    });
    const previous = get.self<WaitingAttentionTotals>();
    return previous._tag === "Some" &&
      previous.value.thisThread === next.thisThread &&
      previous.value.allThreads === next.allThreads &&
      previous.value.threads === next.threads
      ? previous.value
      : next;
  }).pipe(Atom.withLabel(`mobile:waiting-scope-totals:${threadKey}`)),
);

/** The threads All threads counts, read only while its sheet is open. */
export const waitingThreadRowsAtom = Atom.family((threadKey: string) =>
  Atom.make((get) =>
    waitingThreadRows(get(environmentThreadShells.quietThreadShellsAtom), {
      waitingCardsEnvironmentIds: get(waitingCardsEnvironmentIdsAtom),
      current: parseScopedThreadKey(threadKey),
    }),
  ).pipe(Atom.withLabel(`mobile:waiting-thread-rows:${threadKey}`)),
);
