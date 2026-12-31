import type { SidebarFilterMode } from "@weave/client-runtime/state/sidebar-filters";

import { isMacPlatform } from "~/lib/utils";

/** What a press on a value asks for: only it, or with Ctrl (Cmd on a Mac) everything but it. */
export const pressedFilterMode = (
  event: Pick<MouseEvent, "ctrlKey" | "metaKey">,
): SidebarFilterMode =>
  (isMacPlatform(navigator.platform) ? event.metaKey : event.ctrlKey) ? "hide" : "only";
