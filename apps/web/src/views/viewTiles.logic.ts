import { scopedThreadKey } from "@weave/client-runtime/environment";
import { ScopedThreadRef } from "@weave/contracts";
import * as Schema from "effect/Schema";

import {
  isGlobalViewId,
  migrateViewId,
  migrateViewTarget,
  storedViewId,
  VIEW_TITLES,
  WORK_TABS,
  workTab,
  type ViewId,
  type WorkTab,
} from "../components/ToolSidebar.logic";
import type { RightPanelSurface } from "../rightPanelStore";

export type ViewSurface = Extract<RightPanelSurface, { kind: "view" }>;

/**
 * A view tab in a thread's tiles. Its id names another thread only when it shows one, so a view of
 * the tile's own thread, or a global view, has the same id in every thread and can be saved.
 */
export function viewSurface(
  viewId: ViewId,
  owner: ScopedThreadRef,
  thread: ScopedThreadRef | null,
  tab?: WorkTab,
): ViewSurface {
  const key =
    tab === "work-map:activity"
      ? "timeline"
      : tab === "work-map:pull-requests"
        ? "pull-requests"
        : storedViewId(viewId);
  const id: ViewSurface["id"] = `view:${key}`;
  const selection = tab ? { workTab: tab } : {};
  const other =
    (viewId === "work-map" || !isGlobalViewId(viewId)) &&
    thread !== null &&
    scopedThreadKey(thread) !== scopedThreadKey(owner)
      ? thread
      : null;
  return other
    ? {
        id: `${id}:${scopedThreadKey(other)}`,
        kind: "view",
        viewId,
        threadRef: other,
        ...selection,
      }
    : { id, kind: "view", viewId, ...selection };
}

/**
 * The Work tile to open or focus for `tab`: the tile already showing that tab, else a new tile
 * under the first of Work's three tile ids no tile holds, starting with the tab's own. A tile
 * keeps its id when its tab changes, so Map, Activity and Pull requests tiles can coexist.
 */
function workTileFor(
  surfaces: ReadonlyArray<RightPanelSurface>,
  owner: ScopedThreadRef,
  thread: ScopedThreadRef | null,
  tab: WorkTab | undefined,
): ViewSurface {
  const wanted = tab ?? WORK_TABS[0];
  const ids = [wanted, ...WORK_TABS.filter((other) => other !== wanted)].map(
    (other) => viewSurface("work-map", owner, thread, other).id,
  );
  const showing = surfaces.find(
    (surface): surface is ViewSurface =>
      surface.kind === "view" &&
      ids.includes(surface.id) &&
      (surface.workTab ?? WORK_TABS[0]) === wanted,
  );
  if (showing) return showing;
  const opened = viewSurface("work-map", owner, thread, tab);
  const id = ids.find((candidate) => !surfaces.some((surface) => surface.id === candidate));
  return id === undefined || id === opened.id ? opened : { ...opened, id, workTab: wanted };
}

/** The tab a view opens as in `owner`'s tiles, or the open Work tile it focuses instead. */
export function openedViewSurface(
  surfaces: ReadonlyArray<RightPanelSurface>,
  viewId: ViewId,
  owner: ScopedThreadRef,
  thread: ScopedThreadRef | null,
  tab?: WorkTab,
): ViewSurface {
  return viewId === "work-map"
    ? workTileFor(surfaces, owner, thread, tab)
    : viewSurface(viewId, owner, thread, tab);
}

/** The thread a view tab shows: the one it was locked to, else its tile's; none for global views. */
export function viewTileThread(
  surface: ViewSurface,
  owner: ScopedThreadRef,
): ScopedThreadRef | null {
  if (surface.viewId !== "work-map" && isGlobalViewId(surface.viewId)) return null;
  return surface.threadRef ?? owner;
}

const StoredViewSurface = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literal("view"),
  viewId: Schema.String,
  workTab: Schema.optionalKey(Schema.String),
  threadRef: Schema.optionalKey(ScopedThreadRef),
});
const decodeStoredViewSurface = Schema.decodeUnknownOption(StoredViewSurface);

/** The view a stored or saved view id opens, or null when it names none. */
function normalizeStoredViewId(id: string): ViewId | null {
  return migrateViewId(id);
}

/** A stored view tab, or null when its view no longer exists or its shape is wrong. */
export function restoreViewSurface(value: unknown): ViewSurface | null {
  const decoded = decodeStoredViewSurface(value);
  if (decoded._tag === "None") return null;
  const { id, viewId: stored, threadRef } = decoded.value;
  const view = migrateViewTarget(stored);
  if (!view || (threadRef && isGlobalViewId(view.view) && view.view !== "work-map")) return null;
  const target = threadRef ? `:${scopedThreadKey(threadRef)}` : "";
  const canonical = `view:${storedViewId(view.view)}${target}`;
  const legacyTab = view.view === "work-map" && workTab(view.section);
  const tabId = normalizeStoredViewTabId(id);
  if (!isViewArea(tabId)) return null;
  const isRetiredWorkTile =
    view.view === "work-map" &&
    (tabId === `view:timeline${target}` || tabId === `view:pull-requests${target}`);
  if (tabId !== canonical && !isRetiredWorkTile) return null;
  const selectedTab = workTab(decoded.value.workTab) ?? (legacyTab || undefined);
  return {
    id: tabId,
    kind: "view",
    viewId: view.view,
    ...(threadRef ? { threadRef } : {}),
    ...(view.view === "work-map" && selectedTab ? { workTab: selectedTab } : {}),
  };
}

/** The stored form uses IDs a build before the view merge can reopen. */
export function persistViewSurface(surface: ViewSurface) {
  return { ...surface, viewId: storedViewId(surface.viewId) };
}

export function isViewArea(area: string): area is `view:${string}` {
  return area.startsWith("view:");
}

/** The view a saved-layout area opens, or null for other areas and views that no longer exist. */
export function viewIdFromArea(area: string): ViewId | null {
  if (!isViewArea(area)) return null;
  return normalizeStoredViewId(area.slice("view:".length));
}

/** Uses the same persisted id for a view tab, its placeholder and its saved area. */
export function normalizeStoredViewTabId(tabId: string): string {
  if (!isViewArea(tabId)) return tabId;
  if (tabId === "view:activity:runs") return "view:timeline";
  const [id = "", ...target] = tabId.slice("view:".length).split(":");
  const view = normalizeStoredViewId(id);
  if (view === null) return tabId;
  const tileId =
    id === "activity" || id === "timeline"
      ? "timeline"
      : id === "pull-requests"
        ? id
        : storedViewId(view);
  return ["view", tileId, ...target].join(":");
}

const WORK_TILE_TITLES: { readonly [Tab in WorkTab]: string } = {
  "work-map:map": "Work map",
  "work-map:activity": "Activity",
  "work-map:pull-requests": "Pull requests",
};

/** A view tile's name; a Work tile is named for its tab, so several can be told apart. */
export function viewTileTitle(viewId: ViewId, tab: WorkTab | undefined): string {
  return viewId === "work-map" ? WORK_TILE_TITLES[tab ?? WORK_TABS[0]] : VIEW_TITLES[viewId];
}

/** The name of the view tile a saved-layout area opens, or null for a view that no longer exists. */
export function viewAreaTitle(area: `view:${string}`): string | null {
  const [id] = normalizeStoredViewTabId(area).slice("view:".length).split(":");
  const target = migrateViewTarget(id);
  return target ? viewTileTitle(target.view, workTab(target.section)) : null;
}

/** "Links" for the tile's own thread, "Links · Other thread" for a view locked elsewhere. */
export function viewTabTitle(viewTitle: string, lockedThreadTitle: string | null): string {
  return lockedThreadTitle === null ? viewTitle : `${viewTitle} · ${lockedThreadTitle}`;
}
