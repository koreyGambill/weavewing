import { scopedThreadKey } from "@weave/client-runtime/environment";
import { threadRuntimeCanArchive } from "@weave/client-runtime/state/models";
import type { ScopedThreadRef } from "@weave/contracts";
import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";
import { createContext, use } from "react";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useQuietThreadShell } from "~/state/entities";
import { canHandoffThreadAtom, openThreadHandoff } from "~/state/peerLinks";
import type { EnvironmentOption } from "../BranchToolbar.logic";

/**
 * Actions the row's location menu offers beside Change folder, supplied by the row that owns the
 * controls behind them. An absent action is not offered.
 */
export interface ComposerLocationActions {
  /** The machine the thread runs on, which the location names in place of its own control. */
  readonly machine?: EnvironmentOption | null | undefined;
  /** Opens the Xwing environment chooser anchored to the location, returning focus there. */
  readonly chooseXwingEnvironment?: ((anchor: HTMLElement) => void) | undefined;
  /** Opens the dialog that creates an Xwing environment and moves the thread into it. */
  readonly newEnvironment?: (() => void) | undefined;
  /**
   * Opens the dialog that moves the thread into a new worktree or Xwing environment on a new
   * branch, returning focus to `returnFocus` when it closes.
   */
  readonly handoffWorktree?: ((returnFocus: HTMLElement | null) => void) | undefined;
}

export const ComposerLocationActionsContext = createContext<ComposerLocationActions>({});

export function useComposerLocationActions(): ComposerLocationActions {
  return use(ComposerLocationActionsContext);
}

/** Whether each started thread's location menu is open, by thread key. */
const locationMenuOpenAtom = Atom.family((_threadKey: string) =>
  Atom.make(false).pipe(Atom.keepAlive),
);

/** How many location pickers show each thread, so other menus offer one only while it exists. */
const locationPickersAtom = Atom.family((_threadKey: string) => Atom.make(0).pipe(Atom.keepAlive));

export function useComposerLocationMenuOpen(threadRef: ScopedThreadRef) {
  const atom = locationMenuOpenAtom(scopedThreadKey(threadRef));
  return [useAtomValue(atom), (open: boolean) => appAtomRegistry.set(atom, open)] as const;
}

/** Counts a mounted location picker for `threadRef` until the returned cleanup runs. */
export function registerComposerLocationPicker(threadRef: ScopedThreadRef): () => void {
  const atom = locationPickersAtom(scopedThreadKey(threadRef));
  appAtomRegistry.update(atom, (count) => count + 1);
  return () => appAtomRegistry.update(atom, (count) => count - 1);
}

/** Opens the thread's location picker, or returns false when none is showing. */
export function openComposerLocationMenu(threadRef: ScopedThreadRef): boolean {
  const key = scopedThreadKey(threadRef);
  if (appAtomRegistry.get(locationPickersAtom(key)) === 0) return false;
  appAtomRegistry.set(locationMenuOpenAtom(key), true);
  return true;
}

export function useComposerLocationPickerShown(threadRef: ScopedThreadRef | null): boolean {
  return (
    useAtomValue(
      threadRef === null ? NO_PICKERS_ATOM : locationPickersAtom(scopedThreadKey(threadRef)),
    ) > 0
  );
}

const NO_PICKERS_ATOM = Atom.make(0);
const CANNOT_HANDOFF_ATOM = Atom.make(false);

/**
 * Continue on another machine for a started thread: null when the thread's server cannot hand
 * threads to a linked machine or this client lacks access, else why it is disabled, if it is.
 */
export function useContinueOnAnotherMachine(threadRef: ScopedThreadRef | null): {
  readonly disabledReason: string | null;
  readonly open: () => void;
} | null {
  const offered = useAtomValue(
    threadRef === null ? CANNOT_HANDOFF_ATOM : canHandoffThreadAtom(threadRef.environmentId),
  );
  const shell = useQuietThreadShell(threadRef);
  if (threadRef === null || !offered || shell === null || shell.archivedAt !== null) return null;
  return {
    // The thread menu's guard: a turn in flight finishes or stops before the thread moves.
    disabledReason: threadRuntimeCanArchive(shell.runtime)
      ? null
      : "Stop the turn or let it finish first.",
    open: () => openThreadHandoff(threadRef),
  };
}
