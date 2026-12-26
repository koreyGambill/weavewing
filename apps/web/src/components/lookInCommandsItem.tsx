import { SearchIcon } from "lucide-react";

import { dispatchCommandPalette } from "../commandPaletteStore";
import type { CommandPaletteActionItem } from "./CommandPalette.logic";

/**
 * The way on from a search without results: the palette, with the same words.
 * A row, so the arrow keys and Enter reach it: Tab switches tabs in the search dialog.
 */
export function buildLookInCommandsItem(query: string): CommandPaletteActionItem | null {
  const words = query.trim();
  if (!words) return null;
  return {
    kind: "action",
    value: "search:look-in-commands",
    title: `Look for "${words}" in commands`,
    searchTerms: [],
    icon: <SearchIcon className="size-4 text-muted-foreground" />,
    keepOpen: true,
    run: async () => dispatchCommandPalette({ _tag: "OpenCommands", query: words }),
  };
}
