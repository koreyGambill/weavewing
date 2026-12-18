import { scopedThreadKey } from "@weave/client-runtime/environment";
import type { ScopedThreadRef } from "@weave/contracts";
import { useNavigate } from "@tanstack/react-router";
import { create } from "zustand";

import type { LocalAreaKind } from "../waiting/waitingStrip.logic";

/**
 * What the quick look above a thread's composer can show: a button above the composer, or a
 * control in the row below it.
 */
export type QuickLookKind =
  | LocalAreaKind
  | "collaboration"
  | "agents"
  | "automations"
  | "context"
  | "work";

interface OpenArea {
  readonly kind: QuickLookKind;
  /** The tab the quick look shows, for kinds with peer tabs; null shows the kind's first tab. */
  readonly tab: string | null;
  /** The control focus returns to when the area closes, if it is still on screen. */
  readonly opener: HTMLElement | null;
  /**
   * Raised each time a control opens or retargets the area, which then takes the keyboard; 0 when
   * nothing asked, as for a goal revealed from elsewhere.
   */
  readonly focusRequest: number;
  /** A pinned quick look stays open when the user clicks elsewhere in the chat. */
  readonly pinned: boolean;
  /** Covers the composer, which stays mounted with its draft, until restored. */
  readonly expanded: boolean;
  /** The goal the URL revealed Goals on, dropped from the URL when the user leaves Goals. */
  readonly revealedGoal: string | null;
}

/**
 * The one quick look above each thread's composer. The buttons above the composer and the
 * controls in the row below it open it, so its state lives outside both. The outlet is the
 * element above the draft that a control in the row renders its quick look into.
 */
const useComposerLocalAreaStore = create<{
  readonly open: Readonly<Record<string, OpenArea>>;
  readonly outlets: Readonly<Record<string, HTMLElement>>;
  /** The height the user dragged quick looks to, shared by every thread; null fits content. */
  readonly height: number | null;
  /** Threads whose Collaboration quick look also lists what no longer waits, by thread key. */
  readonly history: Readonly<Record<string, true>>;
}>(() => ({ open: {}, outlets: {}, height: null, history: {} }));

const update = (key: string, entry: OpenArea | null) =>
  useComposerLocalAreaStore.setState((state) => {
    const { [key]: _previous, ...rest } = state.open;
    return { open: entry === null ? rest : { ...rest, [key]: entry } };
  });

const patch = (threadRef: ScopedThreadRef, change: Partial<OpenArea>) => {
  const key = scopedThreadKey(threadRef);
  const current = useComposerLocalAreaStore.getState().open[key];
  if (current !== undefined) update(key, { ...current, ...change });
};

/** Opens Goals on a goal revealed from elsewhere, without taking the keyboard. */
export function revealComposerLocalArea(threadRef: ScopedThreadRef, goal: string) {
  update(scopedThreadKey(threadRef), {
    kind: "goals",
    tab: null,
    opener: null,
    focusRequest: 0,
    pinned: false,
    expanded: false,
    revealedGoal: goal,
  });
}

/**
 * Closes the thread's area without moving focus, as when its content leaves. Leaving the thread
 * passes `keepPinned`, so a pinned quick look is there again on return.
 */
export function dropComposerLocalArea(
  threadRef: ScopedThreadRef,
  options?: { readonly keepPinned: boolean },
) {
  const key = scopedThreadKey(threadRef);
  const current = useComposerLocalAreaStore.getState().open[key];
  if (current === undefined) return;
  if (options?.keepPinned && current.pinned)
    update(key, { ...current, opener: null, focusRequest: 0 });
  else update(key, null);
}

export function setComposerQuickLookPinned(threadRef: ScopedThreadRef, pinned: boolean) {
  patch(threadRef, { pinned });
}

export function setComposerQuickLookExpanded(threadRef: ScopedThreadRef, expanded: boolean) {
  patch(threadRef, { expanded });
}

export function setComposerQuickLookTab(threadRef: ScopedThreadRef, tab: string) {
  patch(threadRef, { tab });
}

export function setComposerQuickLookHeight(height: number | null) {
  useComposerLocalAreaStore.setState({ height });
}

export function useComposerQuickLookHeight() {
  return useComposerLocalAreaStore((state) => state.height);
}

/** Whether the thread's Collaboration quick look lists history beside what waits. */
export function useComposerQuickLookHistory(threadRef: ScopedThreadRef): boolean {
  const key = scopedThreadKey(threadRef);
  return useComposerLocalAreaStore((state) => state.history[key] === true);
}

export function setComposerQuickLookHistory(threadRef: ScopedThreadRef, shown: boolean) {
  const key = scopedThreadKey(threadRef);
  useComposerLocalAreaStore.setState((state) => {
    const { [key]: _previous, ...rest } = state.history;
    return { history: shown ? { ...rest, [key]: true } : rest };
  });
}

/** Registers the element above the thread's draft that quick looks from the row render into. */
export function setComposerQuickLookOutlet(
  threadRef: ScopedThreadRef,
  element: HTMLElement | null,
) {
  const key = scopedThreadKey(threadRef);
  useComposerLocalAreaStore.setState((state) => {
    const { [key]: previous, ...rest } = state.outlets;
    if (element === null) return previous === undefined ? state : { outlets: rest };
    return previous === element ? state : { outlets: { ...rest, [key]: element } };
  });
}

/** The thread's open quick look, or null. */
export function useComposerQuickLookState(threadRef: ScopedThreadRef | null) {
  const key = threadRef === null ? null : scopedThreadKey(threadRef);
  return useComposerLocalAreaStore((state) => (key === null ? null : (state.open[key] ?? null)));
}

/** The element a row control renders its open quick look into, while `kind` is the open one. */
export function useComposerQuickLookOutlet(
  threadRef: ScopedThreadRef | null,
  kind: QuickLookKind,
): HTMLElement | null {
  const key = threadRef === null ? null : scopedThreadKey(threadRef);
  return useComposerLocalAreaStore((state) =>
    key !== null && state.open[key]?.kind === kind ? (state.outlets[key] ?? null) : null,
  );
}

/** Whether opening `kind` on `tab` would close the open quick look instead, as a toggle does. */
export function quickLookToggleCloses(
  open: Pick<OpenArea, "kind" | "tab"> | null,
  kind: QuickLookKind,
  tab: string | null,
): boolean {
  return open !== null && open.kind === kind && (tab === null || open.tab === tab);
}

/** The thread's open quick look and the controls' ways to change it. */
export function useComposerLocalArea(threadRef: ScopedThreadRef | null) {
  const key = threadRef === null ? null : scopedThreadKey(threadRef);
  const open = useComposerQuickLookState(threadRef);
  const navigate = useNavigate();
  const select = (
    kind: QuickLookKind | null,
    opener: HTMLElement | null = null,
    tab: string | null = null,
  ) => {
    if (key === null) return;
    const current = useComposerLocalAreaStore.getState().open[key];
    // Leaving Goals drops the goal the URL reveals, so the reveal does not reopen Goals.
    if (current?.kind === "goals" && kind !== "goals" && current.revealedGoal !== null)
      void navigate({
        to: ".",
        search: ({ focusGoal: _dismissed, ...search }) => search,
        replace: true,
      });
    update(
      key,
      kind === null
        ? null
        : {
            kind,
            tab,
            opener,
            focusRequest: (current?.focusRequest ?? 0) + 1,
            // Switching kinds in an open quick look keeps how the user arranged it.
            pinned: current?.pinned ?? false,
            expanded: current?.expanded ?? false,
            revealedGoal: null,
          },
    );
  };
  const close = () => {
    const opener = open?.opener ?? null;
    select(null);
    if (opener?.isConnected) opener.focus();
  };
  return {
    open,
    select,
    /**
     * Opens `kind` on `tab`, or closes it when it is already open on that tab, as its control's
     * click does. A control naming no tab closes the kind on any tab.
     */
    toggle: (kind: QuickLookKind, opener: HTMLElement | null, tab: string | null = null) => {
      if (quickLookToggleCloses(open, kind, tab)) close();
      else select(kind, opener, tab);
    },
    /** Closes the area and hands focus back to the control that opened it. */
    close,
  };
}

/** Whether the thread's chat shows a place for quick looks above its draft. */
export function useComposerQuickLookAvailable(threadRef: ScopedThreadRef | null): boolean {
  const key = threadRef === null ? null : scopedThreadKey(threadRef);
  return useComposerLocalAreaStore((state) => key !== null && state.outlets[key] !== undefined);
}
