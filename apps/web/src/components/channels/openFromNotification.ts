import type { AnyRouter } from "@tanstack/react-router";

import { useToolSidebarStore } from "../../toolSidebarStore";
import { useSettingsTile } from "../settings/settingsTile";
import {
  closeAppModal,
  getAppModalReturnThreadTarget,
  isAppModalPage,
} from "../sidebar/mainAppLocation";
import { windowStays } from "./alertFocus";

/**
 * Opens a notification's target in the side panel, and closes a Settings or Usage page over it.
 * Settings in a tile sits beside the panel and stays, and so does a page with a dialog open on it.
 */
export function openFromNotification(router: AnyRouter, open: () => void) {
  const { pathname } = router.state.location;
  const tiled = pathname !== "/usage" && useSettingsTile.getState().ownerKey !== null;
  open();
  if (!isAppModalPage(pathname) || tiled || windowStays()) return;
  // Arriving at another thread closes the panel unless it was opened for that thread.
  const back = getAppModalReturnThreadTarget();
  const { view, dispatch } = useToolSidebarStore.getState();
  if (back?.kind === "server")
    dispatch({ type: "show", view, thread: back.threadRef, arriving: true });
  // A field commits what was typed when it loses the focus, not when it goes away.
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  void closeAppModal(router);
}
