import { useContext, type CSSProperties, type ReactNode } from "react";

import { TileAppearanceContext } from "../hooks/tileAppearance";
import { useTheme } from "../hooks/useTheme";
import {
  getThemeColorsForMode,
  getThemeColorVariable,
  type ThemeColorRole,
  type ThemeDefinition,
} from "../themePalette";

/**
 * An area in a drop-down tile. A session's theme gives the panel only its terminal colors, which
 * an area's own controls would clash with, so the area takes the whole theme.
 */
export function DropdownAreaFrame({
  area,
  theme,
  children,
}: {
  readonly area: string;
  readonly theme: ThemeDefinition | undefined;
  readonly children: ReactNode;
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
      data-dropdown-area={area}
      style={style}
    >
      {children}
    </div>
  );
}
