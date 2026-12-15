import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { resolveStorage } from "./lib/storage";
import { CURRENT_THREAD_SCOPE, isScopedPanel, setPanelThreadScope } from "./panelThreadScope";
import {
  INITIAL_SIDE_AREA,
  SIDE_AREA_WIDE_MEDIA_QUERY,
  adoptRetiredRail,
  restoreSideArea,
  storedSideAreaView,
  storedHiddenViews,
  storedViewId,
  toolOrderOf,
  type RetiredRailSelection,
  transitionSideArea,
  type SideAreaAction,
  type SideAreaContext,
  type SideAreaState,
  type ViewId,
  type ViewSectionId,
} from "./components/ToolSidebar.logic";

interface SideAreaStore extends SideAreaState {
  dispatch: (action: SideAreaAction) => void;
  consumeRevealSection: (section: ViewSectionId) => void;
}

// What had focus when the side area opened; closing hands focus back to it.
let returnFocus: HTMLElement | null = null;
let focusOnOpen = false;
// Whether the left rail's stored selection has yet to move here. Version 1 is written from the
// load that hands it off, so only state stored at version 1 means it already moved; older, missing
// or unreadable state is still waiting for it.
let railHandoffPending = true;
let storedBeforeHandoff = false;
// Counts requests to open a view, so a click that opened one is not also a click outside it.
let openRequests = 0;

// Where a request to open a view is made from; the mounted side area answers it.
let readContext = (): SideAreaContext => ({ route: null, selected: null });

/** Lets the side area say which route is open and which thread it follows; returns the undo. */
export function provideSideAreaContext(reader: () => SideAreaContext): () => void {
  readContext = reader;
  return () => {
    if (readContext === reader) readContext = () => ({ route: null, selected: null });
  };
}

/** The route's thread and the thread the side area follows there, at call time. */
export function readSideAreaContext(): SideAreaContext {
  return readContext();
}

/** How many requests to open a view have been made; changes when an action opens or switches one. */
export function sideAreaOpenRequests(): number {
  return openRequests;
}

/** True once after an action opened the side area, so a reload that restores it open keeps focus. */
export function takeSideAreaFocusRequest(request: number): boolean {
  if (request !== openRequests) return false;
  const requested = focusOnOpen;
  focusOnOpen = false;
  return requested;
}

/** A resolved history entry: its path, key and position; unset before the first resolves. */
export interface SideAreaRoute {
  readonly pathname: string | undefined;
  readonly key: string | undefined;
  readonly index: number | undefined;
}

let handoff: {
  readonly from: SideAreaRoute;
  readonly toIndex: number;
} | null = null;

/**
 * Opens `view` in the side area now and keeps it open while the page that asked navigates from
 * history entry `from` to entry `toIndex`: that route change does not close the side area, and
 * focus stays in it. Any other route change ignores the handoff.
 */
export function requestSideAreaHandoff(
  view: ViewId,
  from: SideAreaRoute,
  toIndex: number,
  section?: ViewSectionId,
) {
  handoff = { from, toIndex };
  useToolSidebarStore
    .getState()
    .dispatch({ type: "show", view, keepScope: true, ...(section ? { section } : {}) });
}

/** Drops a pending handoff unless `route` is the entry it goes to. */
export function cancelSideAreaHandoff(route?: SideAreaRoute) {
  if (route === undefined || !isSideAreaHandoffArriving(route)) handoff = null;
}

/** True when `route` is the entry a pending handoff goes to, which must not close the side area. */
export function isSideAreaHandoffArriving(route: SideAreaRoute): boolean {
  return (
    handoff !== null &&
    handoff.toIndex === route.index &&
    handoff.from.key !== route.key &&
    handoff.from.pathname !== route.pathname
  );
}

/**
 * Ends the handoff arriving on `route` and returns true, or false when none arrives there.
 * Closing the side area afterwards returns focus to `returnTo`, a control on this route.
 */
export function completeSideAreaHandoff(route: SideAreaRoute, returnTo: HTMLElement | null) {
  if (!isSideAreaHandoffArriving(route)) return false;
  handoff = null;
  returnFocus = returnTo;
  return true;
}

export function toggleSideArea() {
  useToolSidebarStore.getState().dispatch({
    type: window.matchMedia(SIDE_AREA_WIDE_MEDIA_QUERY).matches ? "toggleStrip" : "toggle",
  });
}

export const useToolSidebarStore = create<SideAreaStore>()(
  persist(
    (set, get) => ({
      ...INITIAL_SIDE_AREA,
      consumeRevealSection: (section) =>
        set((state) => (state.revealSection === section ? { revealSection: null } : state)),
      dispatch: (request) => {
        const action: SideAreaAction =
          request.type === "show" && request.thread !== undefined && request.context === undefined
            ? { ...request, context: readContext() }
            : request;
        const { open: wasOpen, view: wasView } = get();
        const next = transitionSideArea(get(), action);
        const stripPress = action.type === "pressStripView";
        if (stripPress && next.open && document.activeElement instanceof HTMLElement) {
          returnFocus = document.activeElement;
        }
        if (
          action.type === "show" ||
          action.type === "toggleView" ||
          stripPress ||
          next.open !== wasOpen
        ) {
          openRequests += 1;
        }
        if (!stripPress && !wasOpen && next.open) {
          returnFocus =
            document.activeElement instanceof HTMLElement ? document.activeElement : null;
        }
        if (
          next.open &&
          (!wasOpen || action.type === "show" || action.type === "toggleView" || stripPress)
        ) {
          focusOnOpen = true;
        }
        // Focus the user moved elsewhere while it was open stays where they put it.
        const active = document.activeElement;
        const focusInside =
          active === null ||
          active === document.body ||
          active.closest("[data-side-area]") !== null;
        set(next);
        // Opening a panel with a thread scope shows the thread it is attached to; an opener that
        // names another thread or an item sets its own scope after this.
        if (
          next.open &&
          (!wasOpen || next.view !== wasView || action.type === "show") &&
          isScopedPanel(next.view) &&
          !(action.type === "show" && action.keepScope)
        )
          setPanelThreadScope(next.view, CURRENT_THREAD_SCOPE);
        if (wasOpen && !next.open) {
          const target = returnFocus;
          returnFocus = null;
          focusOnOpen = false;
          if (focusInside && target?.isConnected) target.focus({ preventScroll: true });
        }
      },
    }),
    {
      name: "weavewing_tool_sidebar",
      version: 1,
      storage: createJSONStorage(() => resolveStorage(globalThis.localStorage)),
      partialize: ({
        open,
        stripVisible,
        stripExpanded,
        view,
        width,
        pinned,
        takesRoom,
        hidden,
        toolGroups,
        locked,
        threadView,
        threadSection,
        revealSection,
        workTab,
        libraryTab,
        contextTab,
      }) => ({
        open,
        stripVisible,
        stripExpanded,
        // Older builds open Artifacts for the Library showing it.
        ...storedSideAreaView(
          view,
          view === "links" && libraryTab === "links:artifacts" ? libraryTab : revealSection,
        ),
        width,
        pinned,
        takesRoom,
        hidden: storedHiddenViews(hidden),
        toolGroups,
        // Builds from before groups read the flat order.
        toolOrder: toolOrderOf(toolGroups),
        locked,
        workTab,
        libraryTab,
        contextTab,
        threadView: storedViewId(threadView, threadSection),
      }),
      // Before version 1 no handoff had happened; the shape is read by `restoreSideArea`.
      migrate: (persisted) => {
        storedBeforeHandoff = true;
        return persisted as SideAreaStore;
      },
      merge: (persisted, current) => {
        railHandoffPending = persisted === undefined || storedBeforeHandoff;
        storedBeforeHandoff = false;
        return { ...current, ...restoreSideArea(persisted) };
      },
    },
  ),
);

/**
 * Carries the retired left rail's stored selection into the side area, once: only while the side
 * area's own stored state predates it. The rail's store calls this when it migrates.
 */
export function adoptRetiredRailSelection(rail: RetiredRailSelection) {
  if (!railHandoffPending) return;
  railHandoffPending = false;
  useToolSidebarStore.setState((state) => adoptRetiredRail(state, rail));
}

/**
 * Shows the content the side area covers, such as the drop-down terminal or a newly opened tile:
 * a maximized side area returns to its width beside the content, and a full-width sheet closes.
 */
export function makeRoomBesideSideArea() {
  const state = useToolSidebarStore.getState();
  if (!state.open) return;
  if (!window.matchMedia(SIDE_AREA_WIDE_MEDIA_QUERY).matches) state.dispatch({ type: "close" });
  else if (state.maximized) state.dispatch({ type: "restore" });
}

/** Moves focus to the side area's title or view picker once it has rendered. */
export function focusSideArea() {
  requestAnimationFrame(() =>
    document
      .querySelector<HTMLElement>("#side-area [data-side-area-picker]")
      ?.focus({ preventScroll: true }),
  );
}
