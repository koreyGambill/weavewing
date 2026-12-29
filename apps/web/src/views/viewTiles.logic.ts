import { scopedThreadKey } from "@weave/client-runtime/environment";
import { ScopedThreadRef } from "@weave/contracts";
import * as Schema from "effect/Schema";

import {
  contextTab,
  DEFAULT_LIBRARY_TILE,
  SAVED_LIBRARY_TILE,
  DEFAULT_WORK_TAB,
  isGlobalViewId,
  LIBRARY_TILES,
  migrateViewId,
  migrateViewTarget,
  storedViewId,
  VIEW_TITLES,
  viewTabOf,
  WORK_TABS,
  type ViewId,
  type ViewTab,
} from "../components/ToolSidebar.logic";
import type { RightPanelSurface } from "../rightPanelStore";

export type ViewSurface = Extract<RightPanelSurface, { kind: "view" }>;

/** Thread views and Work can show another thread; other global views span every thread. */
function showsOneThread(viewId: ViewId): boolean {
  return viewId === "work-map" || !isGlobalViewId(viewId);
}

/**
 * A view tab in a thread's tiles. Its id names another thread only when it shows one, so a view of
 * the tile's own thread, or a global view, has the same id in every thread and can be saved.
 */
export function viewSurface(
  viewId: ViewId,
  owner: ScopedThreadRef,
  thread: ScopedThreadRef | null,
  tab: ViewTab | undefined = viewId === "links" ? DEFAULT_LIBRARY_TILE : undefined,
): ViewSurface {
  const key = tab && viewTabOf(viewId, tab) ? TAB_TILE_KEYS[tab] : storedViewId(viewId);
  const id: ViewSurface["id"] = `view:${key}`;
  const other =
    showsOneThread(viewId) && thread !== null && scopedThreadKey(thread) !== scopedThreadKey(owner)
      ? thread
      : null;
  return other
    ? {
        id: `${id}:${scopedThreadKey(other)}`,
        kind: "view",
        viewId,
        threadRef: other,
      }
    : { id, kind: "view", viewId };
}

/**
 * A Work or Library tile's id names its tab, so one tile shows each tab of a thread. Each key is
 * the id the tab had as a view of its own, so older builds reopen the tile.
 */
const TAB_TILE_KEYS: { readonly [Tab in ViewTab]: string } = {
  "work-map:workmap": "thread-map",
  "work-map:initiative": "initiative",
  "work-map:map": "work-map",
  "work-map:activity": "timeline",
  "work-map:pull-requests": "pull-requests",
  "work-map:bitwing": "bitwing",
  "links:links": "links",
  "links:artifacts": "artifacts",
  "links:everything": "library-everything",
};

/** Each view's tabs and the one a tile without a known tab shows. */
const TILE_TABS = {
  "work-map": { tabs: WORK_TABS, fallback: DEFAULT_WORK_TAB },
  links: { tabs: LIBRARY_TILES, fallback: SAVED_LIBRARY_TILE },
} as const satisfies Partial<
  Record<ViewId, { readonly tabs: ReadonlyArray<ViewTab>; readonly fallback: ViewTab }>
>;

function tileTabs(viewId: ViewId) {
  return viewId === "work-map" || viewId === "links" ? TILE_TABS[viewId] : null;
}

/** The tab a Work or Library tile shows, read from its id; nothing for other views. */
export function viewTileTab(surface: ViewSurface): ViewTab | undefined {
  const tabs = tileTabs(surface.viewId);
  if (!tabs) return undefined;
  const [key] = surface.id.slice("view:".length).split(":");
  return tabs.tabs.find((tab) => TAB_TILE_KEYS[tab] === key) ?? tabs.fallback;
}

/** The thread a view tab shows: the one it was locked to, else its tile's; none for global views. */
export function viewTileThread(
  surface: ViewSurface,
  owner: ScopedThreadRef,
): ScopedThreadRef | null {
  if (!showsOneThread(surface.viewId)) return null;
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

/**
 * A stored view tab, or null when its view no longer exists, its shape is wrong, or every id it
 * could take is in `taken`. A Work tile's id names its tab; a tile stored with a tab its id
 * disagrees with keeps its id, or takes the id for that tab when its own is taken. A retired view
 * that became one of Context's tabs reopens as a Context tile on that tab.
 */
export function restoreViewSurface(
  value: unknown,
  taken: ReadonlySet<string> = new Set(),
): ViewSurface | null {
  const decoded = decodeStoredViewSurface(value);
  if (decoded._tag === "None") return null;
  const { id, viewId: stored } = decoded.value;
  const view = migrateViewTarget(stored);
  // Waiting once showed one thread, so a tile stored locked to one reopens as the unlocked view.
  const threadRef = view?.view === "questions" ? undefined : decoded.value.threadRef;
  if (!view || (threadRef && !showsOneThread(view.view))) return null;
  const target = threadRef ? `:${scopedThreadKey(threadRef)}` : "";
  const canonical = `view:${storedViewId(view.view)}${target}`;
  const tabId = normalizeStoredViewTabId(id);
  if (!isViewArea(tabId)) return null;
  const tabs = tileTabs(view.view)?.tabs ?? [];
  const isTabTile = tabs.some((tab) => tabId === `view:${TAB_TILE_KEYS[tab]}${target}`);
  if (tabId !== canonical && !isTabTile) return null;
  const storedTab = tabs.find((tab) => tab === decoded.value.workTab);
  const free = [tabId, ...(storedTab ? [`view:${TAB_TILE_KEYS[storedTab]}${target}`] : [])].find(
    (candidate) => !taken.has(candidate),
  );
  if (free === undefined) return null;
  const shownContextTab = view.view === "details" ? contextTab(view.section) : undefined;
  return {
    id: free as ViewSurface["id"],
    kind: "view",
    viewId: view.view,
    ...(threadRef ? { threadRef } : {}),
    ...(shownContextTab ? { contextTab: shownContextTab } : {}),
  };
}

/** The stored form uses IDs a build before the view merge can reopen, without a tile's choices. */
export function persistViewSurface({
  initiative: _chosen,
  contextTab: _shown,
  ...surface
}: ViewSurface) {
  const tab = viewTileTab(surface);
  const viewId =
    tab === "work-map:workmap" ||
    tab === "work-map:initiative" ||
    tab === "work-map:bitwing" ||
    tab === "links:artifacts" ||
    tab === "links:everything"
      ? TAB_TILE_KEYS[tab]
      : storedViewId(surface.viewId);
  return { ...surface, viewId };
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
  if (view === "questions") return `view:${storedViewId(view)}`;
  const tab = viewTabOf(view, migrateViewTarget(id)?.section);
  const tileId = tab ? TAB_TILE_KEYS[tab] : storedViewId(view);
  return ["view", tileId, ...target].join(":");
}

const TAB_TILE_TITLES: { readonly [Tab in ViewTab]: string } = {
  "work-map:workmap": "Workmap",
  "work-map:initiative": "Arc",
  "work-map:map": "Environments",
  "work-map:activity": "Activity",
  "work-map:pull-requests": "Pull requests",
  "work-map:bitwing": "Bitwing",
  "links:links": VIEW_TITLES.links,
  "links:artifacts": VIEW_TITLES.links,
  "links:everything": VIEW_TITLES.links,
};

/** A view tile's name; a Work tile is named for its tab, so several can be told apart. */
export function viewTileTitle(viewId: ViewId, tab: ViewTab | undefined): string {
  const tabs = tileTabs(viewId);
  return tabs ? TAB_TILE_TITLES[tab ?? tabs.fallback] : VIEW_TITLES[viewId];
}

/** The name of the view tile a saved-layout area opens, or null for a view that no longer exists. */
export function viewAreaTitle(area: `view:${string}`): string | null {
  const [id] = normalizeStoredViewTabId(area).slice("view:".length).split(":");
  const target = migrateViewTarget(id);
  return target ? viewTileTitle(target.view, viewTabOf(target.view, target.section)) : null;
}

/** "Links" for the tile's own thread, "Links · Other thread" for a view locked elsewhere. */
export function viewTabTitle(viewTitle: string, lockedThreadTitle: string | null): string {
  return lockedThreadTitle === null ? viewTitle : `${viewTitle} · ${lockedThreadTitle}`;
}
