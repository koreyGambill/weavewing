import { useRouter, type AnyRouter } from "@tanstack/react-router";
import type { ScopedThreadRef } from "@weave/contracts";
import { useEffect } from "react";
import { flushSync } from "react-dom";

import { readSideAreaContext, useToolSidebarStore } from "~/toolSidebarStore";
import { type LibraryTab, SIDE_AREA_WIDE_MEDIA_QUERY } from "../ToolSidebar.logic";
import type { LibraryLinksPosition } from "./IndexedThreadLinks";

declare module "@tanstack/react-router" {
  interface HistoryState {
    libraryFileReturn?: {
      readonly panel?: { readonly thread: ScopedThreadRef; readonly tab: LibraryTab } | undefined;
      readonly links?: LibraryLinksPosition | undefined;
    };
  }
}

/** Puts a pinned panel beside the tiles, where the window has room for both. */
function makeRoomBeside(panel: ReturnType<typeof useToolSidebarStore.getState>) {
  if (!panel.pinned || !window.matchMedia(SIDE_AREA_WIDE_MEDIA_QUERY).matches) return false;
  if (panel.maximized) panel.dispatch({ type: "restore" });
  if (!panel.takesRoom && !panel.floating) panel.dispatch({ type: "takeRoom" });
  return true;
}

/**
 * Clears the side panel's Library out of a file's way. A pinned one stays, beside the file; any
 * other closes, and Back opens it again. Says whether it closed.
 */
export function leaveLibraryForFile(router: AnyRouter, links?: LibraryLinksPosition): boolean {
  const panel = useToolSidebarStore.getState();
  const thread = readSideAreaContext().route;
  const isInPanel = panel.open && panel.view === "links" && thread !== null;
  const shown = isInPanel && !makeRoomBeside(panel) ? { thread, tab: panel.libraryTab } : undefined;
  if (!shown && !links) return false;
  const { history } = router;
  const { __TSR_key, __TSR_index: _index, key: _key, ...state } = history.location.state;
  history.replace(history.location.href, {
    ...state,
    ...(history.location.hash && __TSR_key
      ? { assistantCitationActivation: state.assistantCitationActivation ?? __TSR_key }
      : {}),
    libraryFileReturn: { panel: shown, links },
  });
  history.flush();
  if (shown) panel.dispatch({ type: "close" });
  return shown !== undefined;
}

export function useLibraryFileHistory() {
  const router = useRouter();
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- reopens the saved Library tab when browser history returns to it
  useEffect(
    () =>
      router.history.subscribe(({ location, action }) => {
        const saved = location.state.libraryFileReturn?.panel;
        if (!saved || action.type === "PUSH" || action.type === "REPLACE") return;
        flushSync(() => {
          const { dispatch } = useToolSidebarStore.getState();
          dispatch({
            type: "show",
            view: "links",
            thread: saved.thread,
            arriving: true,
          });
          dispatch({ type: "selectLibraryTab", tab: saved.tab });
        });
      }),
    [router],
  );
}
