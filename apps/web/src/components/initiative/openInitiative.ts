import type { EnvironmentId, ScopedThreadRef } from "@weave/contracts";
import { readSideAreaContext, useToolSidebarStore } from "../../toolSidebarStore";
import { pushChosenArc } from "./arcHistory";
import { arcSection } from "./arcSection";

/**
 * Shows an arc, or one goal in it, in Work's Arc tab in the side panel, or why it cannot. Without an
 * environment it shows the first connected one holding the arc.
 */
export function openInitiative(
  environmentId: EnvironmentId | null,
  groupId: string,
  {
    goalId = null,
    add = false,
    arrivingAt = null,
  }: {
    readonly goalId?: string | null;
    /** Opens the form that adds a goal. */
    readonly add?: boolean;
    /** The thread being navigated to, where the panel stays open on arrival. */
    readonly arrivingAt?: ScopedThreadRef | null;
  } = {},
) {
  const context = readSideAreaContext();
  const thread = arrivingAt ?? context.selected;
  const section = arcSection(
    environmentId,
    groupId,
    goalId === null ? { kind: "list" } : { kind: "goal", id: goalId },
    add,
  );
  // Going back must not bring a form up again, and navigating adds a step of its own.
  if (!add && !arrivingAt) pushChosenArc(section);
  useToolSidebarStore.getState().dispatch({
    type: "show",
    view: "work-map",
    section,
    ...(thread ? { thread } : {}),
    ...(arrivingAt ? { arriving: true, context } : {}),
  });
}
