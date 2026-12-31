import { createContext, use, useLayoutEffect, useState } from "react";

import type { InspectorContent } from "../features/layout/inspector-panes";
import type { NativeLayoutMetrics } from "../lib/reserved-regions";

export const NativeWorkspaceModeContext = createContext(false);
/**
 * Each workspace tab slot renders the same routes, so header options a screen sets are kept per
 * slot (by route key) instead of on the shared route: a slot's header then never shows options
 * another slot set, and switching tabs has nothing left to update.
 */
export interface WorkspaceSlotOptions {
  readonly byRoute: ReadonlyMap<string, object>;
  readonly set: (routeKey: string, options: object) => void;
  /** Forgets a closed route's options. */
  readonly remove?: (routeKey: string) => void;
}
export const WorkspaceSlotOptionsContext = createContext<WorkspaceSlotOptions | null>(null);

export function useWorkspaceSlotOptions(): WorkspaceSlotOptions {
  const [byRoute, setByRoute] = useState<ReadonlyMap<string, object>>(new Map());
  // Kept, so writers and the cleanups that depend on them don't re-run on every write.
  const [writers] = useState(() => ({
    set: (routeKey: string, options: object) =>
      setByRoute((current) =>
        new Map(current).set(routeKey, { ...current.get(routeKey), ...options }),
      ),
    remove: (routeKey: string) =>
      setByRoute((current) => {
        if (!current.has(routeKey)) return current;
        const next = new Map(current);
        next.delete(routeKey);
        return next;
      }),
  }));
  return { byRoute, ...writers };
}

/**
 * Drops a route's slot options once its screen is gone. Their callbacks reach everything the
 * screen showed, so a closed thread would otherwise stay in memory.
 */
export function SlotOptionsLifetime(props: { readonly routeKey: string }) {
  const { routeKey } = props;
  const remove = use(WorkspaceSlotOptionsContext)?.remove;
  // A layout effect, so a screen that moves to another container writes its options after this.
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- frees the closed screen's header options, which outlive it in the tab slot
  useLayoutEffect(() => () => remove?.(routeKey), [remove, routeKey]);
  return null;
}

/** A route's options with whatever its screens set within this slot on top. */
export function slotScreenOptions<Options extends object>(
  slot: WorkspaceSlotOptions | null,
  routeKey: string | undefined,
  options: Options,
): Options {
  const own = routeKey === undefined ? undefined : slot?.byRoute.get(routeKey);
  return own ? { ...options, ...own } : options;
}

/** Retained tabs must not update another tab's navigation options. */
export const NativeWorkspaceTabActivityContext = createContext<{
  readonly active: boolean;
  readonly isActive: () => boolean;
  /**
   * A tab not shown yet mounts only its header, so UIKit can put it in the window once before
   * the first visit; it writes header options while inactive and loads nothing.
   */
  readonly headerOnly?: boolean;
} | null>(null);
/**
 * What the shown workspace tab measured per column. UIKit lays out bars and safe areas only for
 * the selected tab, so a tab that hasn't been shown yet starts from these instead.
 */
export const WorkspaceColumnMetricsContext = createContext<{
  readonly byColumn: ReadonlyMap<string, NativeLayoutMetrics>;
  readonly publish: (column: string, metrics: NativeLayoutMetrics) => void;
} | null>(null);
export const NativePrimaryColumnContext = createContext<{
  readonly presented: boolean;
  readonly selectedThreadKey: string | null;
  readonly selectedPullRequestKey: string | null;
} | null>(null);
export const NativeWorkspaceInspectorContext = createContext<{
  readonly content: InspectorContent | undefined;
  readonly visible: boolean;
}>({ content: undefined, visible: false });
