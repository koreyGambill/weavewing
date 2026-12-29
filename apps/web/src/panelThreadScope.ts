import { scopedThreadKey } from "@weave/client-runtime/environment";
import type { ScopedThreadRef } from "@weave/contracts";
import { create } from "zustand";

/**
 * Which threads a panel that spans threads lists: `current` follows the thread the panel is
 * attached to, `all` lists every thread, and `thread` is one thread the user or an opener picked.
 */
export type PanelThreadScope =
  | { readonly kind: "current" }
  | { readonly kind: "all" }
  | { readonly kind: "thread"; readonly thread: ScopedThreadRef };

export const CURRENT_THREAD_SCOPE: PanelThreadScope = { kind: "current" };
export const ALL_THREADS_SCOPE: PanelThreadScope = { kind: "all" };

/** The side-area views with a thread scope. */
const SCOPED_PANELS = ["questions", "automations"] as const;
export type ScopedPanel = (typeof SCOPED_PANELS)[number];

export const isScopedPanel = (view: string): view is ScopedPanel =>
  (SCOPED_PANELS as ReadonlyArray<string>).includes(view);

/**
 * Each scoped panel's scope, shared by every copy of it. Only handlers change it: the panel's own
 * filter, and the actions that open the panel. Nothing resets it when a copy mounts or unmounts.
 */
export const usePanelThreadScopes = create<Record<ScopedPanel, PanelThreadScope>>(() => ({
  questions: CURRENT_THREAD_SCOPE,
  automations: CURRENT_THREAD_SCOPE,
}));

export function setPanelThreadScope(panel: ScopedPanel, scope: PanelThreadScope) {
  usePanelThreadScopes.setState({ [panel]: scope });
}

const openingScopes: Partial<
  Record<ScopedPanel, (attached: ScopedThreadRef | null) => PanelThreadScope>
> = {};

/** Lets a panel choose what it lists as it opens with no thread named, from what it holds then. */
export function provideOpeningScope(
  panel: ScopedPanel,
  choose: (attached: ScopedThreadRef | null) => PanelThreadScope,
) {
  openingScopes[panel] = choose;
}

export const openingScope = (panel: ScopedPanel, attached: ScopedThreadRef | null) =>
  openingScopes[panel]?.(attached) ?? CURRENT_THREAD_SCOPE;

/** The one thread `scope` lists, or null for every thread; `current` with no thread lists all. */
export function scopedThreadRef(
  scope: PanelThreadScope,
  attached: ScopedThreadRef | null,
): ScopedThreadRef | null {
  if (scope.kind === "all") return null;
  return scope.kind === "thread" ? scope.thread : attached;
}

/**
 * The scope an action that opens a panel sets. With no thread named it is `current`, which is the
 * default view. A named thread is `current` when the panel will be attached to it, and otherwise
 * that thread, so the panel shows it beside another thread such as a focused side chat.
 */
export function openerThreadScope(
  named: ScopedThreadRef | null,
  attachedTo: ScopedThreadRef | null,
): PanelThreadScope {
  if (named === null) return CURRENT_THREAD_SCOPE;
  return attachedTo !== null && scopedThreadKey(named) === scopedThreadKey(attachedTo)
    ? CURRENT_THREAD_SCOPE
    : { kind: "thread", thread: named };
}
