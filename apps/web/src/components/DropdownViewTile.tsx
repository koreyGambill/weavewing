import type { ScopedThreadRef } from "@weave/contracts";
import { useContext, type CSSProperties } from "react";

import { TileAppearanceContext } from "../hooks/tileAppearance";
import { useTheme } from "../hooks/useTheme";
import {
  getThemeColorsForMode,
  getThemeColorVariable,
  type ThemeColorRole,
  type ThemeDefinition,
} from "../themePalette";
import type { ViewSurface } from "../views/viewTiles.logic";
import { ViewTile } from "./chat/ViewTile";

/**
 * An area in a drop-down tile. A session's theme gives the panel only its terminal colors, which
 * an area's own controls would clash with, so the area takes the whole theme.
 */
export function DropdownViewTile({
  surface,
  owner,
  visible,
  theme,
}: {
  readonly surface: ViewSurface;
  readonly owner: ScopedThreadRef;
  readonly visible: boolean;
  readonly theme: ThemeDefinition | undefined;
}) {
  const { resolvedTheme } = useTheme();
  const tileTheme = useContext(TileAppearanceContext);
  const matching = theme && getThemeColorsForMode(theme, resolvedTheme);
  const style =
    theme && tileTheme === null
      ? ({
          ...Object.fromEntries(
            Object.entries(matching ?? theme.colors).map(([role, value]) => [
              getThemeColorVariable(role as ThemeColorRole),
              value,
            ]),
          ),
          colorScheme: matching ? resolvedTheme : theme.appearance,
        } as CSSProperties)
      : undefined;
  return (
    <div
      className="flex h-full min-h-0 flex-col bg-background text-foreground"
      data-dropdown-area={surface.viewId}
      style={style}
    >
      <ViewTile surface={surface} owner={owner} visible={visible} threadless />
    </div>
  );
}
