import { RegistryContext } from "@effect/atom-react";
import { WS_METHODS, type MessageFollowUpUpdateInput } from "@weave/contracts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  runAtomCommand,
} from "@weave/client-runtime/state/runtime";
import type { EnvironmentId } from "@weave/contracts";
import { Atom } from "effect/reactivity";
import { useContext } from "react";
import { reportGroupMutation } from "../components/sidebar/useGroupMutation";
import { connectionAtomRuntime } from "../connection/runtime";
import { subscribeDocumentReturn } from "../lib/documentActivity";
import { channelsAtom } from "./channels";

const localChanges = Atom.make(0).pipe(Atom.keepAlive, Atom.withLabel("followUps:local-changes"));

/** Ticks once per return to the window; an alt-tab fires both focus and visibilitychange. */
export const debouncedReturnSignal = (
  subscribe: (listener: () => void) => () => void,
  debounceMs: number,
) =>
  Atom.make((get) => {
    let returns = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = subscribe(() => {
      clearTimeout(timer);
      timer = setTimeout(() => get.setSelf(++returns), debounceMs);
    });
    get.addFinalizer(() => {
      clearTimeout(timer);
      unsubscribe();
    });
    return returns;
  });

// Other devices' flags have no stream, so a return to the window refetches instead.
const windowReturns = debouncedReturnSignal(subscribeDocumentReturn, 250);
const refreshSignal = Atom.make((get) => `${get(localChanges)}:${get(windowReturns)}`).pipe(
  Atom.withLabel("followUps:refresh"),
);

// Marks on channel posts tell of a change on another device through their channel.
const marksSignal = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => {
    const revisions = get(channelsAtom)
      .filter((entry) => entry.environmentId === environmentId)
      .map(({ channel }) => channel.marksRevision ?? 0);
    return `${get(refreshSignal)}:${revisions.reduce((sum, revision) => sum + revision, 0)}`;
  }).pipe(Atom.withLabel(`followUps:refresh:${environmentId}`)),
);

/** Rows remount while the timeline scrolls, so the cache outlives them briefly. */
export const messageFollowUpsList = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "followUps:list",
  tag: WS_METHODS.messageFollowUpsList,
  staleTimeMs: 10_000,
  idleTtlMs: 60_000,
  refreshTrigger: ({ environmentId }) => marksSignal(environmentId),
  // Own changes tell twice, here and through the channel. This also lets go of the channels with the
  // last view, while the list itself stays cached.
  refreshTriggerWindowMs: () => 50,
});

export const messageFollowUpsUpdate = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "followUps:update",
  tag: WS_METHODS.messageFollowUpsUpdate,
});

/** Runs a follow-up change, then refetches every follow-up list this client shows. */
export function useMessageFollowUpUpdate() {
  const registry = useContext(RegistryContext);
  return async (environmentId: EnvironmentId, input: MessageFollowUpUpdateInput) => {
    const result = await runAtomCommand(
      registry,
      messageFollowUpsUpdate,
      { environmentId, input },
      { label: messageFollowUpsUpdate.label, reportFailure: true, reportDefect: true },
    );
    reportGroupMutation(result, "Could not change the mark");
    registry.set(localChanges, registry.get(localChanges) + 1);
    return result;
  };
}
