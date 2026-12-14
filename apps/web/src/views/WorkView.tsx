import { useAtomValue } from "@effect/atom-react";
import { AuthOrchestrationReadScope, type ScopedThreadRef } from "@weave/contracts";
import { Tabs } from "@base-ui/react/tabs";
import { lazy, Suspense, type ReactNode } from "react";

import { PullRequestListGhost } from "../components/pullRequest/PullRequestGhosts";
import { ThreadTimelineView } from "../components/ThreadTimelineView";
import {
  ThreadDetailsSlot,
  ThreadEnvironments,
  ThreadWorkspaceSummary,
} from "../components/ThreadToolViews";
import { Button } from "../components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "../components/ui/empty";
import {
  DEFAULT_WORK_TAB,
  WORK_TABS,
  workTab,
  type WorkTab,
} from "../components/ToolSidebar.logic";
import { navigateAndFocus } from "../lib/workspaceFocus";
import { cn } from "../lib/utils";
import { useEnvironments } from "../state/environments";
import {
  useEnvironmentScope,
  useEnvironmentsPermittedBy,
  useEnvironmentsWithScope,
} from "../state/session";
import { workMapSnapshot } from "../state/workMap";
import { useToolSidebarStore } from "../toolSidebarStore";
import { useGlobalViewEnvironmentId } from "./globalViewEnvironment";
import { WorkActivitySummary, WorkMapView } from "./WorkMapView";
import { WorkmapView } from "./workmap/WorkmapView";
import type { ViewHost, ViewTarget } from "./viewRegistry";

const PullRequestsTool = lazy(async () => ({
  default: (await import("../components/pullRequest/PullRequestsPage")).PullRequestsTool,
}));

const WORK_TAB_LABELS: Record<WorkTab, { readonly full: string; readonly short?: string }> = {
  "work-map:workmap": { full: "Workmap" },
  "work-map:map": { full: "Environments", short: "Envs" },
  "work-map:activity": { full: "Activity" },
  "work-map:pull-requests": { full: "Pull requests", short: "PRs" },
};

/**
 * Which Work tabs this connection may read. Workmap draws only threads this client already holds.
 * Pull requests needs a server that has sent its config and grants orchestration reads, which the
 * server requires to list them.
 */
function useWorkTabAccess(thread: ScopedThreadRef | null): Record<WorkTab, boolean> {
  const environmentId = useGlobalViewEnvironmentId(thread);
  const { environments } = useEnvironments();
  const mapEnvironments = useEnvironmentsPermittedBy(environments, workMapSnapshot.permissionAtom);
  const canReadActivity = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const pullRequestEnvironments = useEnvironmentsWithScope(
    environments.filter((environment) => environment.serverConfig !== null),
    AuthOrchestrationReadScope,
  );
  return {
    "work-map:workmap": true,
    "work-map:map": mapEnvironments.size > 0,
    "work-map:activity": canReadActivity,
    "work-map:pull-requests": pullRequestEnvironments.size > 0,
  };
}

/**
 * The Work tool's tabs around the selected tab's panel, shared by its hosts and the Pull requests
 * page. `fill` stretches the tabs across a side panel or tile; a page gives them their own width.
 */
export function WorkTabs({
  tab,
  thread,
  onSelect,
  fill,
  children,
}: {
  /** The selected tab; the page that shows it keeps it enabled while access is still loading. */
  tab: WorkTab | undefined;
  thread: ScopedThreadRef | null;
  onSelect: (tab: WorkTab) => void;
  fill: boolean;
  children: ReactNode;
}) {
  const allowed = useWorkTabAccess(thread);
  return (
    <Tabs.Root
      value={tab ?? null}
      onValueChange={(value) => {
        const next = workTab(value);
        if (next && next !== tab) onSelect(next);
      }}
      className="flex min-h-0 min-w-0 flex-1 flex-col"
    >
      <div className="@container/work-tabs shrink-0 px-2.5 py-2">
        <Tabs.List
          aria-label="Work tabs"
          data-work-tabs={fill ? "fill" : "page"}
          className={cn(
            "flex gap-0.5 rounded-lg bg-input/40 p-0.5",
            fill ? "w-full *:flex-1" : "w-fit",
          )}
        >
          {WORK_TABS.map((id) => (
            <Tabs.Tab
              key={id}
              value={id}
              data-work-tab={id}
              disabled={id !== tab && !allowed[id]}
              className="inline-flex h-6 min-w-0 cursor-pointer select-none items-center justify-center whitespace-nowrap rounded-md px-2 font-medium text-muted-foreground text-xs outline-none transition-colors hover:bg-background/55 hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-active:bg-background data-active:text-foreground data-active:shadow-xs/10 data-disabled:pointer-events-none data-disabled:opacity-64 dark:hover:bg-input/32 dark:data-active:bg-input pointer-coarse:min-h-8"
            >
              <WorkTabLabel {...WORK_TAB_LABELS[id]} />
            </Tabs.Tab>
          ))}
        </Tabs.List>
      </div>
      {tab ? (
        <Tabs.Panel
          value={tab}
          className="flex min-h-0 min-w-0 flex-1 flex-col outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          {children}
        </Tabs.Panel>
      ) : (
        children
      )}
    </Tabs.Root>
  );
}

/** A tab's name, shortened where four full names would not fit; it keeps its full accessible name. */
function WorkTabLabel({ full, short }: { full: string; short?: string }) {
  if (!short) return full;
  return (
    <>
      <span className="@max-[21rem]/work-tabs:sr-only">{full}</span>
      <span aria-hidden className="hidden @max-[21rem]/work-tabs:inline">
        {short}
      </span>
    </>
  );
}

/**
 * Navigates to the full page at `pathname` showing `tab`, and focuses that tab there in place of
 * the page's own entry focus. A side panel or tile may show the same tab, so it names the page.
 */
export function navigateToWorkTab(
  tab: WorkTab,
  pathname: "/view/work-map" | "/pull-requests",
  navigate: () => Promise<unknown>,
) {
  navigateAndFocus(
    {
      area: "document",
      selector: `[data-work-tabs="page"] [data-work-tab="${tab}"][aria-selected="true"]`,
    },
    pathname,
    navigate,
  );
}

export function WorkView({
  target,
  width,
  host,
  workTab: selectedTab,
  onWorkTabChange,
  onOpenInSidePanel,
}: {
  target: ViewTarget;
  width: number;
  host: ViewHost;
  workTab?: WorkTab;
  onWorkTabChange?: (tab: WorkTab) => void;
  onOpenInSidePanel?: () => void;
}) {
  const panelTab = useToolSidebarStore((state) => state.workTab);
  const preferredTab = host === "panel" ? panelTab : (selectedTab ?? DEFAULT_WORK_TAB);
  const thread = target.threadRef;
  const allowed = useWorkTabAccess(thread);
  const tab = allowed[preferredTab] ? preferredTab : WORK_TABS.find((id) => allowed[id]);

  function selectTab(value: WorkTab) {
    if (host === "panel")
      useToolSidebarStore.getState().dispatch({ type: "selectWorkTab", tab: value });
    else onWorkTabChange?.(value);
  }

  return (
    <section aria-label="Work" className="flex min-h-0 min-w-0 flex-1 flex-col">
      <WorkTabs tab={tab} thread={thread} onSelect={selectTab} fill={host !== "page"}>
        {tab === "work-map:workmap" ? <WorkmapView host={host} /> : null}
        {tab === "work-map:map" ? (
          <WorkEnvironments
            thread={host === "page" ? null : thread}
            host={host === "tile" ? "tile" : "panel"}
            width={width}
          />
        ) : null}
        {tab === "work-map:activity" ? (
          <WorkActivity
            key={thread ? `${thread.environmentId}:${thread.threadId}` : null}
            thread={thread}
            host={host}
            onOpenInSidePanel={onOpenInSidePanel}
          />
        ) : null}
        {tab === "work-map:pull-requests" ? (
          <Suspense fallback={<PullRequestListGhost rows={7} caption="Loading pull requests…" />}>
            <PullRequestsTool />
          </Suspense>
        ) : null}
        {tab === undefined ? (
          <p className="p-3 text-sm text-muted-foreground">
            Work is unavailable on this connection.
          </p>
        ) : null}
      </WorkTabs>
    </section>
  );
}

/** The thread's own workspace and environments, above the work in flight across environments. */
function WorkEnvironments({
  thread,
  host,
  width,
}: {
  thread: ScopedThreadRef | null;
  host: "tile" | "panel";
  width: number;
}) {
  if (!thread) return <WorkMapView width={width} />;
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <section aria-label="This thread" className="shrink-0 border-b pb-2">
        <ThreadDetailsSlot
          threadRef={thread}
          part="environment"
          host={host}
          fallback={<ThreadWorkspaceSummary threadRef={thread} />}
        />
        <div className="px-2.5 pt-2 empty:hidden">
          <ThreadEnvironments
            key={`${thread.environmentId}:${thread.threadId}`}
            threadRef={thread}
          />
        </div>
      </section>
      <div className="flex shrink-0 flex-col">
        <WorkMapView width={width} />
      </div>
    </div>
  );
}

function WorkActivity({
  thread,
  host,
  onOpenInSidePanel,
}: {
  thread: ScopedThreadRef | null;
  host: ViewHost;
  onOpenInSidePanel: (() => void) | undefined;
}) {
  const canReadMap = useAtomValue(workMapSnapshot.permissionAtom(thread?.environmentId ?? null));
  if (thread)
    return (
      <section aria-label="Activity" className="flex min-h-0 flex-1 flex-col overflow-auto">
        {canReadMap ? <WorkActivitySummary thread={thread} /> : null}
        {host === "page" ? null : (
          <ThreadDetailsSlot threadRef={thread} part="lineage" host={host} />
        )}
        <ThreadTimelineView threadRef={thread} />
      </section>
    );
  // A page shows no thread, so it offers the way back to the one it was opened from.
  return onOpenInSidePanel ? (
    <Empty className="flex-1">
      <EmptyHeader>
        <EmptyTitle>Activity follows a thread</EmptyTitle>
        <EmptyDescription>
          Return to the thread to see its activity beside it in the side panel.
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button size="sm" variant="outline" onClick={onOpenInSidePanel}>
          Return to thread
        </Button>
      </EmptyContent>
    </Empty>
  ) : (
    <p className="p-3 text-sm text-muted-foreground">Open a thread to see its activity.</p>
  );
}
