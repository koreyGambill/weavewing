import type { EnvironmentId, GroupId } from "@weave/contracts";
import { readSideAreaContext, useToolSidebarStore } from "../../toolSidebarStore";

export function openInitiative(environmentId: EnvironmentId, groupId: GroupId, add = false) {
  const thread = readSideAreaContext().selected;
  useToolSidebarStore.getState().dispatch({
    type: "show",
    view: "initiative",
    section: `initiative:${encodeURIComponent(environmentId)}:${encodeURIComponent(groupId)}:${add}`,
    ...(thread ? { thread } : {}),
  });
}
