import * as Schema from "effect/Schema";

import { isElectron } from "../../env";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { isMacPlatform } from "../../lib/utils";
import { TILE_GUTTER_PX } from "../../threadTileLayout";

export function useComfyTileSpacing() {
  return useLocalStorage("weave:comfy-tile-spacing", true, Schema.Boolean);
}

/** Pixels between two tiles; each tile is inset by half of it. */
export function tileGutter(comfy: boolean): number {
  return comfy ? 10 : TILE_GUTTER_PX;
}

/** On the Mac app the main tile reaches the window's top edge and its tab names the thread. */
export const desktopNamesThreadInTile = () => isElectron && isMacPlatform(navigator.platform);
