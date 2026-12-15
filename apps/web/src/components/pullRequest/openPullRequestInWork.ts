import { PULL_REQUESTS_PANEL_REF, useRightPanelStore } from "../../rightPanelStore";
import { useToolSidebarStore } from "../../toolSidebarStore";

type PullRequestTarget = Parameters<
  ReturnType<typeof useRightPanelStore.getState>["openPullRequest"]
>[1];

/**
 * Shows Work's Pull requests tab in the side panel, with `target` open in its detail when given.
 * The side panel's tab shows the pull requests no thread holds.
 */
export function openPullRequestInWork(target?: PullRequestTarget) {
  if (target) useRightPanelStore.getState().openPullRequest(PULL_REQUESTS_PANEL_REF, target);
  useToolSidebarStore
    .getState()
    .dispatch({ type: "show", view: "work-map", section: "work-map:pull-requests" });
}
