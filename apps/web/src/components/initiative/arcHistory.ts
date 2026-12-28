import { useRouter, type AnyRouter } from "@tanstack/react-router";
import { ScopedThreadRef } from "@weave/contracts";
import { useEffect } from "react";
import { flushSync } from "react-dom";
import { readSideAreaContext, useToolSidebarStore } from "../../toolSidebarStore";
import { SIDE_AREA_WIDE_MEDIA_QUERY, type SideAreaState } from "../ToolSidebar.logic";
import { arcPlace, type ArcSection } from "./arcSection";

/**
 * What the side panel's arc page showed at a place in the browser's history. Only the side panel
 * writes one: a page has one Back button, so a tile keeps its own way back to its list instead.
 */
interface ArcHistoryEntry {
  readonly section: ArcSection | null;
  /** Going back from here returns to the list. */
  readonly fromList: boolean;
  /** The panel covered the page. */
  readonly maximized: boolean;
  /** The route's thread, beside which the panel opens again. */
  readonly thread: ScopedThreadRef | null;
}

declare module "@tanstack/react-router" {
  interface HistoryState {
    arc?: ArcHistoryEntry;
  }
}

const showsArc = ({ open, view, workTab }: SideAreaState) =>
  open && view === "work-map" && workTab === "work-map:initiative";

const sameThread = (a: ScopedThreadRef | null, b: ScopedThreadRef | null) =>
  a?.environmentId === b?.environmentId && a?.threadId === b?.threadId;

/** Everything else the entry holds, and no second reveal of a message the address points at. */
function keptState({ history }: AnyRouter) {
  const { __TSR_key, __TSR_index: _index, key: _key, arc: _arc, ...state } = history.location.state;
  return {
    ...state,
    ...(history.location.hash && __TSR_key
      ? { assistantCitationActivation: state.assistantCitationActivation ?? __TSR_key }
      : {}),
  };
}

const entryFor = (section: ArcSection | null, fromList: boolean): ArcHistoryEntry => ({
  section,
  fromList,
  maximized: useToolSidebarStore.getState().maximized,
  thread: readSideAreaContext().route,
});

/** Lets Back return to what the side panel's arc page shows now, before something leaves it. */
export function noteArcPlace(router: AnyRouter) {
  const panel = useToolSidebarStore.getState();
  if (!showsArc(panel)) return;
  const { history } = router;
  const { arc } = history.location.state;
  const fromList = arc?.section === panel.arc && arc.fromList;
  history.replace(history.location.href, {
    ...keptState(router),
    arc: entryFor(panel.arc, fromList),
  });
  // A push right after would otherwise merge with this, and this entry would lose its place.
  history.flush();
}

/** Adds a step to the browser's history for something newly opened on the side panel's arc page. */
export function pushArcPlace(router: AnyRouter, section: ArcSection, fromList: boolean) {
  const state = keptState(router);
  noteArcPlace(router);
  const { history } = router;
  history.push(
    history.location.href,
    { ...state, arc: entryFor(section, fromList) },
    { ignoreBlocker: true },
  );
}

/** Where the side panel is, for what opens an arc in it from elsewhere. */
let panelRouter: AnyRouter | null = null;

/** Adds the step a press in the list adds, for another arc chosen while the panel shows one. */
export function pushChosenArc(section: ArcSection) {
  const panel = useToolSidebarStore.getState();
  if (panelRouter === null || !showsArc(panel) || panel.arc === section) return;
  const inList = panel.arc === null || arcPlace(panel.arc).view.kind === "list";
  pushArcPlace(panelRouter, section, inList);
}

/** Goes back to the list the shown goal or summary was opened from; false when it was not. */
export function backToArcList({ history }: AnyRouter) {
  const { arc } = history.location.state;
  if (!arc?.fromList || arc.section !== useToolSidebarStore.getState().arc) return false;
  history.back({ ignoreBlocker: true });
  return true;
}

/** Keeps Work open as it is, on an arc or the Workmap, beside `thread`, which the caller opens. */
export function keepWorkBeside(thread: ScopedThreadRef) {
  const { open, view, dispatch } = useToolSidebarStore.getState();
  if (!open || view !== "work-map" || sameThread(thread, readSideAreaContext().route)) return;
  dispatch({ type: "show", view, thread, arriving: true, keepScope: true });
}

/** Shows an entry's arc or goal again, opening the panel where it has closed or shows another tool. */
function returnTo({ section, maximized, thread }: ArcHistoryEntry) {
  const { dispatch, ...panel } = useToolSidebarStore.getState();
  const here = sameThread(thread, readSideAreaContext().route);
  if (!showsArc(panel) || !here) {
    dispatch({
      type: "show",
      view: "work-map",
      section: "work-map:initiative",
      // The route is still on its way there, and leaving the other thread would close the panel.
      ...(here || thread === null ? {} : { thread, arriving: true }),
    });
    if (
      maximized &&
      !useToolSidebarStore.getState().maximized &&
      window.matchMedia(SIDE_AREA_WIDE_MEDIA_QUERY).matches
    )
      dispatch({ type: "maximize" });
  }
  dispatch({ type: "selectArc", arc: section });
}

/**
 * Follows the browser's Back and Forward for the side panel. It belongs beside the panel, not in the
 * arc page, so that a step back is seen also after the page has closed or changed its tab.
 */
export function useArcHistory() {
  const router = useRouter();
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- listens to the browser's Back and Forward
  useEffect(() => {
    panelRouter = router;
    const unsubscribe = router.history.subscribe(({ location, action }) => {
      if (action.type === "PUSH" || action.type === "REPLACE") return;
      const { arc } = location.state;
      if (arc) flushSync(() => returnTo(arc));
    });
    return () => {
      unsubscribe();
      if (panelRouter === router) panelRouter = null;
    };
  }, [router]);
}
