import type { SidebarOrder, SidebarView } from "@weave/contracts/settings";
import { useState } from "react";

import { isDefaultSidebarRowLayout } from "../components/sidebar/sidebarRowItems";
import { updateClientSettings, useClientSettings } from "./useSettings";

export const SIDEBAR_VIEWS: ReadonlyArray<{
  readonly id: SidebarView;
  readonly label: string;
  readonly detail: string;
}> = [
  { id: "arcs", label: "Arcs", detail: "Threads under the outcome they serve" },
  { id: "recent", label: "Recent", detail: "One list, latest first" },
  { id: "compact", label: "Compact", detail: "Arcs, one short line per thread" },
  { id: "custom", label: "Custom", detail: "Your own grouping and row details" },
];

export const SIDEBAR_ORDERS: ReadonlyArray<{ readonly id: SidebarOrder; readonly label: string }> =
  [
    { id: "recency", label: "Recency" },
    { id: "newest", label: "Fixed, newest first" },
    { id: "oldest", label: "Fixed, oldest first" },
    { id: "manual", label: "Fixed by hand" },
  ];

export const THREAD_NUMBERS_KEY = "weave:sidebar:thread-numbers";
export const DENSE_PROJECT_ICONS_KEY = "weave:sidebar:dense-project-icons";

// The switches the old View menu kept in the browser; any of them saved means a chosen layout.
const CUSTOM_LAYOUT_KEYS = [
  "weave:sidebar:group-by",
  "weave:sidebar:thread-order",
  THREAD_NUMBERS_KEY,
  DENSE_PROJECT_ICONS_KEY,
];

/** The thread list's view and order. A sidebar customized before the views existed opens in Custom. */
export function useSidebarView() {
  const chosen = useClientSettings((settings) => settings.sidebarView);
  const order = useClientSettings((settings) => settings.sidebarOrder);
  const customRows = useClientSettings(
    (settings) =>
      !isDefaultSidebarRowLayout(settings) ||
      settings.boringSidebarEnabled ||
      settings.sidebarThreadDenseRows === true ||
      settings.sidebarThreadSmallText ||
      settings.sidebarThreadTitleWrap ||
      settings.sidebarThreadHideLabels,
  );
  const [customBrowser] = useState(() =>
    CUSTOM_LAYOUT_KEYS.some((key) => localStorage.getItem(key) !== null),
  );
  return {
    view: chosen ?? (customRows || customBrowser ? "custom" : "arcs"),
    order,
    setView: (view: SidebarView) => updateClientSettings({ sidebarView: view }),
    setOrder: (next: SidebarOrder) => updateClientSettings({ sidebarOrder: next }),
  };
}
