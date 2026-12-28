import { createContext } from "react";
import type { ThemeAppearance, ThemeColors } from "../themePalette";

export type TileAppearance = {
  readonly scheme: ThemeAppearance;
  readonly colors: ThemeColors;
};

export const TileAppearanceContext = createContext<TileAppearance | null>(null);
