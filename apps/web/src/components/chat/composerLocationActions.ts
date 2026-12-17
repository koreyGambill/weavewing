import { threadRuntimeCanArchive } from "@weave/client-runtime/state/models";
import type { ScopedThreadRef } from "@weave/contracts";
import { useAtomValue } from "@effect/atom-react";
import { createContext, use } from "react";

import { useQuietThreadShell } from "~/state/entities";
import {
  canHandoffThreadAtom,
  cannotHandoffThreadAtom,
  openThreadHandoff,
} from "~/state/peerLinks";
import type { EnvironmentOption } from "../BranchToolbar.logic";

/**
 * Actions the row's location menu offers beside Change folder, supplied by the row that owns the
 * controls behind them. An absent action is not offered.
 */
export interface ComposerLocationActions {
  /** The machine the thread runs on, which the location names in place of its own control. */
  readonly machine?: EnvironmentOption | null | undefined;
  /** Opens the dialog that clones the thread's project onto another connected machine. */
  readonly addToMachine?: (() => void) | undefined;
  /** Opens the Xwing environment chooser anchored to `anchor`, returning focus there. */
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

/** Where a started thread runs and the ways to move it, as its location picker shows them. */
export interface ComposerLocation {
  readonly threadRef: ScopedThreadRef;
  readonly folder: string;
  readonly environmentLabel: string | null;
  readonly shortcut: string | null;
  readonly actions: ComposerLocationActions;
}

/**
 * A chat view's handle on its location picker, so the send menu offers the same actions. Read it
 * as a menu opens; it is null while no started thread's location is showing.
 */
export interface ComposerLocationHandle {
  readonly location: () => ComposerLocation;
}

/**
 * Continue on another machine for a started thread: null when the thread's server cannot hand
 * threads to a linked machine or this client lacks access, else why it is disabled, if it is.
 */
export function useContinueOnAnotherMachine(threadRef: ScopedThreadRef | null): {
  readonly disabledReason: string | null;
  readonly open: () => void;
} | null {
  const offered = useAtomValue(
    threadRef === null ? cannotHandoffThreadAtom : canHandoffThreadAtom(threadRef.environmentId),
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
