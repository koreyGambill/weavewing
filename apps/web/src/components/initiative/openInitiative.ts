import type { EnvironmentId, ScopedThreadRef } from "@weave/contracts";
import { readSideAreaContext, useToolSidebarStore } from "../../toolSidebarStore";

/** The Work section that shows an initiative, with its add-thread form open when `add` is set. */
export function initiativeSection(
  environmentId: EnvironmentId | null,
  groupId: string,
  add = false,
): `initiative:${string}` {
  return `initiative:${encodeURIComponent(environmentId ?? "")}:${encodeURIComponent(groupId)}:${add}`;
}

/** The initiative a side panel section shows, without its add-thread form, else null. */
export function initiativeOfSection(section: string | null): `initiative:${string}` | null {
  if (!section?.startsWith("initiative:")) return null;
  const [, environment = "", group = ""] = section.split(":");
  return group ? `initiative:${environment}:${group}:false` : null;
}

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
    section: initiativeSection(environmentId, groupId, add),
    ...(thread ? { thread } : {}),
    ...(arrivingAt ? { arriving: true, context } : {}),
  });
}
