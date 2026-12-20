import { PULL_REQUESTS_PANEL_REF, useRightPanelStore } from "../../rightPanelStore";
import { readSideAreaContext, useToolSidebarStore } from "../../toolSidebarStore";

import { pullRequestWorkPanelRef } from "./pullRequestWorkScope.logic";

type PullRequestTarget = Parameters<
  ReturnType<typeof useRightPanelStore.getState>["openPullRequest"]
>[1];

/**
 * Shows Work's Pull requests tab in the side panel, with `target` open in its detail when given.
 */
export function openPullRequestInWork(target?: PullRequestTarget) {
  const { locked, dispatch } = useToolSidebarStore.getState();
  if (target) {
    const thread = locked ?? readSideAreaContext().selected;
    const ref = pullRequestWorkPanelRef(PULL_REQUESTS_PANEL_REF, thread);
    const environmentId = target.environmentId ?? thread?.environmentId;
    useRightPanelStore.getState().openPullRequest(ref, {
      ...target,
      ...(environmentId === undefined ? {} : { environmentId }),
    });
  }
  dispatch({ type: "show", view: "work-map", section: "work-map:pull-requests" });
}
