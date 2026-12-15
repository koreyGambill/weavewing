import { scopedThreadKey } from "@weave/client-runtime/environment";
import type { ScopedThreadRef } from "@weave/contracts";
import { useNavigate } from "@tanstack/react-router";
import { create } from "zustand";

import type { LocalAreaKind } from "../waiting/waitingStrip.logic";

interface OpenArea {
  readonly thread: string;
  readonly kind: LocalAreaKind;
  /** The control focus returns to when the area closes, if it is still on screen. */
  readonly opener: HTMLElement | null;
  /** Whether the area takes the keyboard as it opens, as it does when a control opens it. */
  readonly focus: boolean;
}

/**
 * The one area above a thread's composer. The buttons above the composer and Goals in the row
 * below it open it, so its state lives outside both.
 */
const useComposerLocalAreaStore = create<{ readonly open: OpenArea | null }>(() => ({
  open: null,
}));

/** Opens `kind` for a goal revealed from elsewhere, without taking the keyboard. */
export function revealComposerLocalArea(threadRef: ScopedThreadRef, kind: LocalAreaKind) {
  useComposerLocalAreaStore.setState({
    open: { thread: scopedThreadKey(threadRef), kind, opener: null, focus: false },
  });
}

/** Closes the thread's area without moving focus, as when its content leaves or the row unmounts. */
export function dropComposerLocalArea(threadRef: ScopedThreadRef) {
  if (useComposerLocalAreaStore.getState().open?.thread === scopedThreadKey(threadRef))
    useComposerLocalAreaStore.setState({ open: null });
}

/**
 * The thread's open area and the controls' ways to change it. Leaving Goals drops `focusedGoal`,
 * the goal the URL reveals, so the reveal does not reopen Goals.
 */
export function useComposerLocalArea(
  threadRef: ScopedThreadRef | null,
  focusedGoal: string | undefined,
) {
  const key = threadRef === null ? null : scopedThreadKey(threadRef);
  const open = useComposerLocalAreaStore((state) =>
    key !== null && state.open?.thread === key ? state.open : null,
  );
  const navigate = useNavigate();
  const select = (kind: LocalAreaKind | null, opener: HTMLElement | null = null) => {
    if (key === null) return;
    const current = useComposerLocalAreaStore.getState().open;
    if (current?.thread === key && current.kind === "goals" && kind !== "goals" && focusedGoal)
      void navigate({
        to: ".",
        search: ({ focusGoal: _dismissed, ...search }) => search,
        replace: true,
      });
    useComposerLocalAreaStore.setState({
      open: kind === null ? null : { thread: key, kind, opener, focus: true },
    });
  };
  return {
    open,
    select,
    /** Opens `kind`, or closes it when it is already open, as its control's click does. */
    toggle: (kind: LocalAreaKind, opener: HTMLElement | null) =>
      select(open?.kind === kind ? null : kind, opener),
    /** Closes the area and hands focus back to the control that opened it. */
    close: () => {
      const opener = open?.opener ?? null;
      select(null);
      if (opener?.isConnected) opener.focus();
    },
  };
}
