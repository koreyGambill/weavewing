import { create } from "zustand";

import { useDropdownTerminalStore } from "../../dropdownTerminalStore";

type Place = "overPanel" | "tile" | "bar";

const useHosts = create<Readonly<Record<Place, HTMLElement | null>>>(() => ({
  overPanel: null,
  tile: null,
  bar: null,
}));

const place = (name: Place) => (node: HTMLElement | null) => {
  if (node === null) return;
  useHosts.setState({ [name]: node });
  return () => {
    if (useHosts.getState()[name] === node) useHosts.setState({ [name]: null });
  };
};

// Refs for the places in the title bar that can hold the label of an incident that was seen.
/** While the side panel covers the whole workspace. */
export const overPanelLabelPlace = place("overPanel");
/** Among the tabs, where tiles share the title bar with the window. */
export const tileLabelPlace = place("tile");
export const barLabelPlace = place("bar");

export const useIncidentLabelHost = () => {
  // The drop-down covers the tiles and leaves the window's own controls free.
  const covered = useDropdownTerminalStore((state) => state.open);
  return useHosts(({ overPanel, tile, bar }) => overPanel ?? (covered ? bar : tile) ?? bar ?? tile);
};
