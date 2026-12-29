import { RegistryContext } from "@effect/atom-react";
import {
  createEnvironmentRpcCommand,
  createEnvironmentGuardedRpcQueryAtomFamily,
  runAtomCommand,
} from "@weave/client-runtime/state/runtime";
import { sessionDeniesScope } from "@weave/client-runtime/state/session";
import {
  AuthOrchestrationReadScope,
  type EnvironmentId,
  type LibraryPin,
  type LibraryPinsUpdateInput,
  type ScopedThreadRef,
  ThreadId,
  WS_METHODS,
} from "@weave/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { useContext } from "react";
import { createJSONStorage, persist } from "zustand/middleware";
import { createStore } from "zustand/vanilla";

import { connectionAtomRuntime } from "../connection/runtime";
import { subscribeDocumentReturn } from "../lib/documentActivity";
import { resolveStorage } from "../lib/storage";
import { debouncedReturnSignal } from "./messageFollowUps";
import { environmentSession } from "./session";

const localChanges = Atom.make(0).pipe(Atom.keepAlive, Atom.withLabel("libraryPins:local-changes"));
// Pins set on another device have no stream, so a return to the window refetches instead.
const windowReturns = debouncedReturnSignal(subscribeDocumentReturn, 250);
const refreshSignal = Atom.make((get) => `${get(localChanges)}:${get(windowReturns)}`).pipe(
  Atom.withLabel("libraryPins:refresh"),
);

const libraryPinsList = createEnvironmentGuardedRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "libraryPins:list",
  tag: WS_METHODS.libraryPinsList,
  staleTimeMs: 10_000,
  idleTtlMs: 60_000,
  refreshTrigger: () => refreshSignal,
});

export const libraryPinsUpdate = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "libraryPins:update",
  tag: WS_METHODS.libraryPinsUpdate,
});

/** Changes a pin, then reads every list of pins this client shows again. */
export function useLibraryPinsUpdate() {
  const registry = useContext(RegistryContext);
  return async (environmentId: EnvironmentId, input: LibraryPinsUpdateInput) => {
    const result = await runAtomCommand(
      registry,
      libraryPinsUpdate,
      { environmentId, input },
      { label: libraryPinsUpdate.label, reportFailure: true, reportDefect: true },
    );
    registry.set(localChanges, registry.get(localChanges) + 1);
    return result;
  };
}

/** One computer's pins: those everywhere, and those of a thread of its own while one is shown. */
const listKey = (environmentId: EnvironmentId, threadId: ThreadId | undefined) =>
  `${environmentId} ${threadId ?? ""}`;

const MAX_KEPT_LISTS = 40;

/**
 * The last lists read, which stand in for a computer that does not answer. They follow the threads
 * saved from it: a refused sign-in takes neither away, but deleting its saved data or removing it does.
 */
export const keptPins = createStore(
  persist<{ readonly lists: Readonly<Record<string, ReadonlyArray<LibraryPin>>> }>(
    () => ({ lists: {} }),
    {
      name: "weave:library-pins:v1",
      storage: createJSONStorage(() =>
        resolveStorage(typeof window === "undefined" ? undefined : window.localStorage),
      ),
    },
  ),
);

/** What each computer answered; null while it has not. */
const answeredPinsAtom = Atom.family((key: string) => {
  const { here, ids } = JSON.parse(key) as {
    readonly here: ScopedThreadRef | null;
    readonly ids: ReadonlyArray<EnvironmentId>;
  };
  return Atom.make((get) =>
    ids.map((environmentId) => {
      const threadId = here?.environmentId === environmentId ? here.threadId : undefined;
      return {
        environmentId,
        threadId,
        refused: sessionDeniesScope(
          get(environmentSession.sessionStateAtom(environmentId)),
          AuthOrchestrationReadScope,
        ),
        // Asked before the rights are known, it would fail and not be asked again.
        pins: get(libraryPinsList.permissionAtom(environmentId))
          ? AsyncResult.getOrElse(
              get(
                libraryPinsList({
                  environmentId,
                  input: threadId === undefined ? {} : { threadId },
                }),
              ),
              (): ReadonlyArray<LibraryPin> | null => null,
            )
          : null,
      };
    }),
  ).pipe(Atom.setIdleTTL(0));
});

export const answeredPins = (here: ScopedThreadRef | null, ids: ReadonlyArray<EnvironmentId>) =>
  answeredPinsAtom(JSON.stringify({ here, ids }));

/** Remembers what was answered, so the pins of a computer still show once it is away. */
export function keepPins(
  answers: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId | undefined;
    readonly pins: ReadonlyArray<LibraryPin> | null;
  }>,
) {
  const { lists } = keptPins.getState();
  const next = { ...lists };
  for (const { environmentId, threadId, pins } of answers) {
    if (pins === null) continue;
    const key = listKey(environmentId, threadId);
    // Moves to the end, as the oldest are dropped first.
    delete next[key];
    if (pins.length > 0) next[key] = pins;
    // Another thread's list may still hold a pin that was everywhere.
    if (threadId !== undefined) {
      const everywhere = pins.filter(({ pinnedIn }) => pinnedIn === null);
      delete next[listKey(environmentId, undefined)];
      if (everywhere.length > 0) next[listKey(environmentId, undefined)] = everywhere;
    }
  }
  const kept = Object.fromEntries(Object.entries(next).slice(-MAX_KEPT_LISTS));
  if (JSON.stringify(kept) !== JSON.stringify(lists)) keptPins.setState({ lists: kept });
}

export function readKeptPins(
  lists: Readonly<Record<string, ReadonlyArray<LibraryPin>>>,
  environmentId: EnvironmentId,
  threadId: ThreadId | undefined,
): ReadonlyArray<LibraryPin> {
  const everywhere = lists[listKey(environmentId, undefined)] ?? [];
  const own = threadId === undefined ? [] : (lists[listKey(environmentId, threadId)] ?? []);
  return [...own.filter(({ pinnedIn }) => pinnedIn !== null), ...everywhere];
}
