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
import {
  DEFAULT_WORK_TAB,
  WORK_TABS,
  workTab,
  type WorkTab,
} from "../components/ToolSidebar.logic";
import { cn } from "../lib/utils";
import {
  arcOfSection,
  sectionAddsGoal,
  type ArcSection,
} from "../components/initiative/arcSection";
import { useInitiativesEnabled } from "../components/initiative/state";
import { bitwingAvailable } from "../state/bitwing";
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
const ArcPage = lazy(async () => ({
  default: (await import("../components/initiative/ArcPage")).ArcPage,
}));
const BitwingTool = lazy(async () => ({
  default: (await import("../components/bitwing/BitwingTool")).BitwingTool,
}));

function TabLoading() {
  return (
    <p role="status" className="p-3 text-xs text-muted-foreground">
      Loading…
    </p>
  );
}

const WORK_TAB_LABELS: Record<WorkTab, { readonly full: string; readonly short?: string }> = {
  "work-map:workmap": { full: "Workmap" },
  "work-map:initiative": { full: "Arc" },
  "work-map:map": { full: "Environments", short: "Envs" },
  "work-map:activity": { full: "Activity" },
  "work-map:pull-requests": { full: "Pull requests", short: "PRs" },
  "work-map:bitwing": { full: "Bitwing" },
};

/**
 * Which Work tabs this connection may open, and which optional tabs stay out of the list unless
 * selected. Pull requests needs a server config and orchestration reads; beside a thread,
 * Environments and Activity always open and each part checks its own access. Initiative opens to
 * say when initiatives are off, and Bitwing needs a connection that may read it.
 */
function useWorkTabAccess(
  thread: ScopedThreadRef | null,
  besideThread: boolean,
): { readonly allowed: Record<WorkTab, boolean>; readonly off: ReadonlySet<WorkTab> } {
  const environmentId = useGlobalViewEnvironmentId(thread);
  const { environments } = useEnvironments();
  const mapEnvironments = useEnvironmentsPermittedBy(environments, workMapSnapshot.permissionAtom);
  const canReadActivity = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const pullRequestEnvironments = useEnvironmentsWithScope(
    environments.filter((environment) => environment.serverConfig !== null),
    AuthOrchestrationReadScope,
  );
  const initiativesEnabled = useInitiativesEnabled();
  const canReadBitwing = useAtomValue(bitwingAvailable(environmentId));
  return {
    allowed: {
      "work-map:workmap": true,
      "work-map:initiative": true,
      "work-map:map": besideThread || mapEnvironments.size > 0,
      "work-map:activity": besideThread || canReadActivity,
      "work-map:pull-requests": pullRequestEnvironments.size > 0,
      "work-map:bitwing": canReadBitwing,
    },
    off: new Set<WorkTab>([
      ...(initiativesEnabled ? [] : ["work-map:initiative" as const]),
      ...(canReadBitwing ? [] : ["work-map:bitwing" as const]),
    ]),
  };
}

/** The Work tool's tabs, as wide as their labels, around the selected tab's panel. */
function WorkTabs({
  tab,
  allowed,
  off,
  onSelect,
  children,
}: {
  /** The selected tab, kept enabled while access is still loading. */
  tab: WorkTab;
  allowed: Record<WorkTab, boolean>;
  off: ReadonlySet<WorkTab>;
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
        <Tabs.List aria-label="Work tabs" className={VIEW_TAB_LIST_CLASS}>
          {WORK_TABS.filter((id) => id === tab || !off.has(id)).map((id) => (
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

/**
 * A tab's name, shortened where the full names would crowd the row; it keeps its full accessible
 * name. Tabs that still do not fit wrap onto a second row.
 */
function WorkTabLabel({ full, short }: { full: string; short?: string }) {
  if (!short) return full;
  return (
    <>
      <span className="@max-[30rem]/work-tabs:sr-only">{full}</span>
      <span aria-hidden className="hidden @max-[30rem]/work-tabs:inline">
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
  initiative = null,
  onInitiativeChange,
}: {
  target: ViewTarget;
  width: number;
  host: ViewHost;
  /** The tab to show; the side panel passes the one it shows for its thread. */
  workTab?: WorkTab;
  onWorkTabChange?: (tab: WorkTab) => void;
  /** The initiative section a tile shows; the side panel keeps its own. */
  initiative?: ArcSection | null;
  onInitiativeChange?: (section: ArcSection | null) => void;
}) {
  const panelArc = useToolSidebarStore((state) => state.arc);
  const panelReveal = useToolSidebarStore((state) => state.revealSection);
  const preferredTab = selectedTab ?? DEFAULT_WORK_TAB;
  const thread = target.threadRef;
  const { allowed, off } = useWorkTabAccess(thread, thread !== null);
  // A tile restored on an optional tab this connection lost says so under that tab's name; the
  // side panel falls back to Workmap.
  const unavailable = host === "tile" && !allowed[preferredTab] && off.has(preferredTab);
  const tab = allowed[preferredTab] || unavailable ? preferredTab : "work-map:workmap";

  function selectTab(value: WorkTab) {
    if (host === "panel")
      useToolSidebarStore.getState().dispatch({ type: "selectWorkTab", tab: value });
    else onWorkTabChange?.(value);
  }

  return (
    <section aria-label="Work" className="flex min-h-0 min-w-0 flex-1 flex-col">
      <WorkTabs tab={tab} allowed={allowed} off={off} onSelect={selectTab}>
        {unavailable ? (
          <p role="status" className="p-3 text-sm text-muted-foreground">
            {WORK_TAB_LABELS[tab].full} is not available on this connection.
          </p>
        ) : null}
        {tab === "work-map:workmap" ? <WorkmapView host={host} thread={thread} /> : null}
        {tab === "work-map:initiative" ? (
          <Suspense fallback={<TabLoading />}>
            {host === "panel" ? (
              <ArcPage
                inHistory
                section={panelArc}
                addsGoal={sectionAddsGoal(panelReveal)}
                onLinkShown={
                  panelReveal !== null && arcOfSection(panelReveal) !== null
                    ? () => useToolSidebarStore.getState().consumeRevealSection(panelReveal)
                    : undefined
                }
                onSection={(arc) =>
                  useToolSidebarStore.getState().dispatch({ type: "selectArc", arc })
                }
              />
            ) : (
              <ArcPage
                inHistory={false}
                section={initiative}
                onSection={(arc) => onInitiativeChange?.(arc)}
              />
            )}
          </Suspense>
        ) : null}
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
            <PullRequestsTool shared={host === "panel"} thread={thread} />
          </Suspense>
        ) : null}
        {tab === "work-map:bitwing" && !unavailable ? (
          <Suspense fallback={<TabLoading />}>
            <BitwingTool threadRef={thread} width={width} />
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
          <WorkMapView width={width} thread={thread} />
        </div>
      ) : null}
    </div>
  );
}

function WorkActivity({ thread, host }: { thread: ScopedThreadRef | null; host: ViewHost }) {
  const canReadMap = useAtomValue(workMapSnapshot.permissionAtom(thread?.environmentId ?? null));
  if (thread)
    return (
      <section aria-label="Activity" className="flex min-h-0 flex-1 flex-col overflow-auto">
        {canReadMap ? <WorkActivitySummary thread={thread} /> : null}
        <ThreadDetailsSlot threadRef={thread} part="lineage" host={host} />
        <ThreadTimelineView threadRef={thread} />
      </section>
    );
  return <p className="p-3 text-sm text-muted-foreground">Open a thread to see its activity.</p>;
}
