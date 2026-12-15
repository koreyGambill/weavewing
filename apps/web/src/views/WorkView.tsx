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
import { VIEW_TAB_CLASS, VIEW_TAB_LIST_CLASS } from "./viewTabs";

const PullRequestsTool = lazy(async () => ({
  default: (await import("../components/pullRequest/PullRequestsTool")).PullRequestsTool,
}));

const WORK_TAB_LABELS: Record<WorkTab, { readonly full: string; readonly short?: string }> = {
  "work-map:workmap": { full: "Workmap" },
  "work-map:map": { full: "Environments", short: "Envs" },
  "work-map:activity": { full: "Activity" },
  "work-map:pull-requests": { full: "Pull requests", short: "PRs" },
};

/**
 * Which Work tabs this connection may open. Workmap draws only threads this client already holds.
 * Pull requests needs a server that has sent its config and grants orchestration reads, which the
 * server requires to list them. Beside a thread, Environments and Activity always open for the
 * thread's own workspace and related threads, and each part checks its own access.
 */
export function useWorkTabAccess(
  thread: ScopedThreadRef | null,
  besideThread: boolean,
): Record<WorkTab, boolean> {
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
    "work-map:map": besideThread || mapEnvironments.size > 0,
    "work-map:activity": besideThread || canReadActivity,
    "work-map:pull-requests": pullRequestEnvironments.size > 0,
  };
}

/** The Work tool's tabs, stretched across its side panel or tile, around the selected tab's panel. */
function WorkTabs({
  tab,
  allowed,
  onSelect,
  children,
}: {
  /** The selected tab, kept enabled while access is still loading. */
  tab: WorkTab;
  allowed: Record<WorkTab, boolean>;
  onSelect: (tab: WorkTab) => void;
  children: ReactNode;
}) {
  return (
    <Tabs.Root
      value={tab}
      onValueChange={(value) => {
        const next = workTab(value);
        if (next && next !== tab) onSelect(next);
      }}
      className="flex min-h-0 min-w-0 flex-1 flex-col"
    >
      <div className="@container/work-tabs shrink-0 px-2.5 py-2">
        <Tabs.List
          aria-label="Work tabs"
          className={cn(VIEW_TAB_LIST_CLASS, "w-full *:flex-auto")}
        >
          {WORK_TABS.map((id) => (
            <Tabs.Tab
              key={id}
              value={id}
              data-work-tab={id}
              data-view-tab={id}
              disabled={id !== tab && !allowed[id]}
              className={VIEW_TAB_CLASS}
            >
              <WorkTabLabel {...WORK_TAB_LABELS[id]} />
            </Tabs.Tab>
          ))}
        </Tabs.List>
      </div>
      <Tabs.Panel
        value={tab}
        className="flex min-h-0 min-w-0 flex-1 flex-col outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        {children}
      </Tabs.Panel>
    </Tabs.Root>
  );
}

/** A tab's name, shortened where four full names would not fit; it keeps its full accessible name. */
function WorkTabLabel({ full, short }: { full: string; short?: string }) {
  if (!short) return full;
  return (
    <>
      <span className="@max-[23rem]/work-tabs:sr-only">{full}</span>
      <span aria-hidden className="hidden @max-[23rem]/work-tabs:inline">
        {short}
      </span>
    </>
  );
}

export function WorkView({
  target,
  width,
  host,
  workTab: selectedTab,
  onWorkTabChange,
}: {
  target: ViewTarget;
  width: number;
  host: ViewHost;
  workTab?: WorkTab;
  onWorkTabChange?: (tab: WorkTab) => void;
}) {
  const panelTab = useToolSidebarStore((state) => state.workTab);
  const preferredTab = host === "panel" ? panelTab : (selectedTab ?? DEFAULT_WORK_TAB);
  const thread = target.threadRef;
  const allowed = useWorkTabAccess(thread, thread !== null);
  const tab = allowed[preferredTab] ? preferredTab : "work-map:workmap";

  function selectTab(value: WorkTab) {
    if (host === "panel")
      useToolSidebarStore.getState().dispatch({ type: "selectWorkTab", tab: value });
    else onWorkTabChange?.(value);
  }

  return (
    <section aria-label="Work" className="flex min-h-0 min-w-0 flex-1 flex-col">
      <WorkTabs tab={tab} allowed={allowed} onSelect={selectTab}>
        {tab === "work-map:workmap" ? <WorkmapView host={host} /> : null}
        {tab === "work-map:map" ? (
          <WorkEnvironments
            thread={thread}
            host={host === "tile" ? "tile" : "panel"}
            width={width}
          />
        ) : null}
        {tab === "work-map:activity" ? (
          <WorkActivity
            key={thread ? `${thread.environmentId}:${thread.threadId}` : null}
            thread={thread}
            host={host}
          />
        ) : null}
        {tab === "work-map:pull-requests" ? (
          <Suspense fallback={<PullRequestListGhost rows={7} caption="Loading pull requests…" />}>
            <PullRequestsTool shared={host === "panel"} />
          </Suspense>
        ) : null}
      </WorkTabs>
    </section>
  );
}

/**
 * The thread's own workspace and environments, above the work in flight across environments where
 * this connection may read it.
 */
function WorkEnvironments({
  thread,
  host,
  width,
}: {
  thread: ScopedThreadRef | null;
  host: "tile" | "panel";
  width: number;
}) {
  const { environments } = useEnvironments();
  const canReadMap =
    useEnvironmentsPermittedBy(environments, workMapSnapshot.permissionAtom).size > 0;
  if (!thread) return <WorkMapView width={width} />;
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <section aria-label="This thread" className={cn("shrink-0 pb-2", canReadMap && "border-b")}>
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
      {canReadMap ? (
        <div className="flex shrink-0 flex-col">
          <WorkMapView width={width} />
        </div>
      ) : null}
    </div>
  );
}

function WorkActivity({
  thread,
  host,
}: {
  thread: ScopedThreadRef | null;
  host: ViewHost;
}) {
  const canReadMap = useAtomValue(workMapSnapshot.permissionAtom(thread?.environmentId ?? null));
  if (thread)
    return (
      <section aria-label="Activity" className="flex min-h-0 flex-1 flex-col overflow-auto">
        {canReadMap ? <WorkActivitySummary thread={thread} /> : null}
        <ThreadDetailsSlot threadRef={thread} part="lineage" host={host} />
        <ThreadTimelineView threadRef={thread} />
      </section>
    );
  return (
    <p className="p-3 text-sm text-muted-foreground">Open a thread to see its activity.</p>
  );
}
