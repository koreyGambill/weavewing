import type { EnvironmentId, ScopedThreadRef } from "@weave/contracts";
import { readSideAreaContext, useToolSidebarStore } from "../../toolSidebarStore";

/**
 * Shows an initiative in Work's Initiative tab in the side panel, or why it cannot. Without an environment it shows the first
 * connected one holding the initiative; with `arrivingAt` it stays open on arrival at that thread.
 */
export function openInitiative(
  environmentId: EnvironmentId | null,
  groupId: string,
  add = false,
  arrivingAt: ScopedThreadRef | null = null,
) {
  const context = readSideAreaContext();
  const thread = arrivingAt ?? context.selected;
  useToolSidebarStore.getState().dispatch({
    type: "show",
    view: "work-map",
    section: `initiative:${encodeURIComponent(environmentId ?? "")}:${encodeURIComponent(groupId)}:${add}`,
    ...(thread ? { thread } : {}),
    ...(arrivingAt ? { arriving: true, context } : {}),
  });
}
