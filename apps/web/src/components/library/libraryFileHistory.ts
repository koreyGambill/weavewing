import { useRouter, type AnyRouter } from "@tanstack/react-router";
import type { ScopedThreadRef } from "@weave/contracts";
import { useEffect } from "react";
import { flushSync } from "react-dom";

import { readSideAreaContext, useToolSidebarStore } from "~/toolSidebarStore";

declare module "@tanstack/react-router" {
  interface HistoryState {
    libraryFileReturn?: {
      readonly panel?: { readonly thread: ScopedThreadRef } | undefined;
    };
  }
}

export function leaveLibraryForFile(router: AnyRouter) {
  const panel = useToolSidebarStore.getState();
  const thread = readSideAreaContext().route;
  if (!panel.open || panel.view !== "links" || thread === null) return;
  const { history } = router;
  const { __TSR_key, __TSR_index: _index, key: _key, ...state } = history.location.state;
  history.replace(history.location.href, {
    ...state,
    ...(history.location.hash && __TSR_key
      ? { assistantCitationActivation: state.assistantCitationActivation ?? __TSR_key }
      : {}),
    libraryFileReturn: { panel: { thread } },
  });
  history.flush();
  panel.dispatch({ type: "close" });
}

export function useLibraryFileHistory() {
  const router = useRouter();
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- reopens the Library when browser history returns to it
  useEffect(
    () =>
      router.history.subscribe(({ location, action }) => {
        const saved = location.state.libraryFileReturn?.panel;
        if (!saved || action.type === "PUSH" || action.type === "REPLACE") return;
        flushSync(() => {
          useToolSidebarStore.getState().dispatch({
            type: "show",
            view: "links",
            thread: saved.thread,
            arriving: true,
          });
        });
      }),
    [router],
  );
}
