import * as Schema from "effect/Schema";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import { TILE_GUTTER_PX } from "../../threadTileLayout";

export function useComfyTileSpacing() {
  return useLocalStorage("weave:comfy-tile-spacing", true, Schema.Boolean);
}

/** Pixels between two tiles; each tile is inset by half of it. */
export function tileGutter(comfy: boolean): number {
  return comfy ? 10 : TILE_GUTTER_PX;
}
