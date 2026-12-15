import { createFileRoute, redirect } from "@tanstack/react-router";

import { readPullRequestListPreferences } from "../components/pullRequest/pullRequestListPreferences";
import { workTab, type WorkTab } from "../components/ToolSidebar.logic";
import { ViewPageHost } from "../views/ViewPageHost";

function ViewPageRoute() {
  const { viewId } = Route.useParams();
  const { tab } = Route.useSearch();
  return <ViewPageHost key={viewId} viewId={viewId} workTab={tab} />;
}

export const Route = createFileRoute("/_chat/view/$viewId")({
  validateSearch: (search: Record<string, unknown>): { tab?: WorkTab; initiative?: string } => {
    const tab = workTab(search.tab);
    return {
      ...(tab ? { tab } : {}),
      ...(typeof search.initiative === "string" ? { initiative: search.initiative } : {}),
    };
  },
  beforeLoad: ({ params, search }) => {
    if (params.viewId === "activity" || params.viewId === "timeline") {
      throw redirect({
        to: "/view/$viewId",
        params: { viewId: "work-map" },
        search: { tab: "work-map:activity" },
        replace: true,
      });
    }
    // Artifacts became a tab of Library, which keeps the Links view's id.
    if (params.viewId === "artifacts") {
      throw redirect({ to: "/view/$viewId", params: { viewId: "links" }, replace: true });
    }
    // Workmap became Work's first tab; its links keep their initiative target.
    if (params.viewId === "thread-map") {
      throw redirect({
        to: "/view/$viewId",
        params: { viewId: "work-map" },
        search: { ...search, tab: "work-map:workmap" },
        replace: true,
      });
    }
    if (
      params.viewId === "pull-requests" ||
      (params.viewId === "work-map" && search.tab === "work-map:pull-requests")
    ) {
      throw redirect({
        to: "/pull-requests",
        search: readPullRequestListPreferences(),
        replace: true,
      });
    }
  },
  component: ViewPageRoute,
});
