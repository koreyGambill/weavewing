import type { ScopedThreadRef } from "@weave/contracts";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";

import {
  type QuickLookKind,
  useComposerQuickLookOutlet,
  useComposerQuickLookState,
} from "./composerLocalAreaState";

/**
 * Renders a row control's quick look into the element above the draft while `kind` is the
 * thread's open quick look, so the control keeps the data and the quick look keeps its place.
 */
export function ComposerQuickLookPortal({
  threadRef,
  kind,
  children,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly kind: QuickLookKind;
  readonly children: (tab: string | null) => ReactNode;
}) {
  const outlet = useComposerQuickLookOutlet(threadRef, kind);
  const state = useComposerQuickLookState(threadRef);
  return outlet === null || state === null ? null : createPortal(children(state.tab), outlet);
}
