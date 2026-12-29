import { create } from "zustand";

/**
 * Where the title bar holds the label of an incident that was seen: beside the window's own
 * controls, which tabs, the side panel's header and the drop-down terminal already keep clear of.
 */
export const useIncidentLabelHost = create<{ readonly node: HTMLElement | null }>(() => ({
  node: null,
}));

export const setIncidentLabelHost = (node: HTMLElement | null) =>
  useIncidentLabelHost.setState({ node });
