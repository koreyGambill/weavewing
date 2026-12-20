import { PULL_REQUESTS_PANEL_REF, useRightPanelStore } from "../../rightPanelStore";
import { useToolSidebarStore } from "../../toolSidebarStore";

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
    const ref = pullRequestWorkPanelRef(PULL_REQUESTS_PANEL_REF, locked);
    const environmentId = target.environmentId ?? locked?.environmentId;
    useRightPanelStore.getState().openPullRequest(ref, {
      ...target,
      ...(environmentId === undefined ? {} : { environmentId }),
    });
  }
  dispatch({ type: "show", view: "work-map", section: "work-map:pull-requests" });
}
