import { redirect } from "@tanstack/react-router";
import type { EnvironmentId, ScopedThreadRef } from "@weave/contracts";

import { openInitiative } from "./components/initiative/openInitiative";
import {
  migrateViewTarget,
  workTab,
  type ViewId,
  type ViewSectionId,
} from "./components/ToolSidebar.logic";
import { openPullRequestInWork } from "./components/pullRequest/openPullRequestInWork";
import type { PullRequestsSearch } from "./components/pullRequest/usePullRequestListView";
import { buildThreadRouteParams } from "./threadRoutes";
import { readSideAreaContext, useToolSidebarStore } from "./toolSidebarStore";
import { viewSupportsHost } from "./views/viewHost.logic";
import { viewDefinition } from "./views/viewRegistry";

/**
 * The side panel view a retired `/view/<id>` link names, with the Work tab or Workmap initiative
 * its search selected. Null when the id names no view the side panel can show.
 */
export function legacyViewTarget(
  viewId: string,
  search: { readonly tab?: unknown; readonly initiative?: unknown },
): { readonly view: ViewId; readonly section?: ViewSectionId } | null {
  const target = migrateViewTarget(viewId);
  if (!target || !viewSupportsHost(viewDefinition(target.view), "panel")) return null;
  // Named, so that the Library leaves whatever it showed before.
  if (target.view === "links")
    return { view: "links", section: target.section ?? "links:everything" };
  if (target.view !== "work-map") return target;
  if (typeof search.initiative === "string" && search.initiative) {
    return { view: "work-map", section: `thread-map:initiative:${search.initiative}` };
  }
  const tab = workTab(search.tab);
  return tab ? { view: "work-map", section: tab } : target;
}

/**
 * Leaves a retired tool page link for the thread the side panel follows, or the start page when
 * there is none, so the link opens its tool beside the conversation rather than in place of it.
 */
function stayBeside(thread: ScopedThreadRef | null = readSideAreaContext().route) {
  return thread
    ? redirect({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(thread),
        replace: true,
      })
    : redirect({ to: "/", replace: true });
}

/**
 * Opens a retired `/view/<id>` link's tool in the side panel, where it stays for the first thread
 * opened when there is none yet. A preload opens nothing.
 */
export function redirectLegacyViewLink(
  viewId: string,
  search: { readonly tab?: unknown; readonly initiative?: unknown },
  preload: boolean,
): never {
  const target = preload ? null : legacyViewTarget(viewId, search);
  if (target) {
    const arriving = readSideAreaContext().route === null;
    useToolSidebarStore.getState().dispatch({ type: "show", ...target, arriving });
  }
  throw stayBeside();
}

/** Opens a retired `/pull-requests` link in Work's Pull requests tab, with its pull request. */
export function redirectLegacyPullRequestsLink(
  search: PullRequestsSearch,
  preload: boolean,
): never {
  if (!preload) {
    const { repository, number, selectedProjectId, selectedEnvironmentId, selectedHost } = search;
    openPullRequestInWork(
      repository && number && selectedProjectId
        ? {
            ...(selectedEnvironmentId ? { environmentId: selectedEnvironmentId } : {}),
            projectId: selectedProjectId,
            ...(selectedHost ? { host: selectedHost } : {}),
            repository,
            number,
            ...(search.selectedUrl
              ? { url: search.selectedUrl, revealUrl: search.selectedUrl }
              : {}),
          }
        : undefined,
    );
  }
  throw stayBeside();
}

/**
 * Opens an `/initiatives/<id>` link, or the goal it names, in Work's Arc tab, beside the thread it named to
 * return to when it named one.
 */
export function redirectLegacyInitiativeLink(
  groupId: string,
  goalId: string | undefined,
  environmentId: EnvironmentId | undefined,
  returnTo: ScopedThreadRef | null,
  preload: boolean,
): never {
  if (!preload)
    openInitiative(environmentId ?? null, groupId, {
      goalId: goalId ?? null,
      arrivingAt: returnTo,
    });
  throw stayBeside(returnTo ?? undefined);
}
