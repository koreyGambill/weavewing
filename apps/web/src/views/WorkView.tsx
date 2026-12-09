import { useAtomValue } from "@effect/atom-react";
import { AuthOrchestrationReadScope, type ScopedThreadRef } from "@weave/contracts";
import { lazy, Suspense } from "react";

import { OPEN_PULL_REQUESTS_FIRST_PAGE } from "../components/pullRequest/pullRequestListOptions";
import { ThreadTimelineView } from "../components/ThreadTimelineView";
import { WORK_TABS, workTab, type WorkTab } from "../components/ToolSidebar.logic";
import { Toggle, ToggleGroup } from "../components/ui/toggle-group";
import { useEnvironments } from "../state/environments";
import { restoredPullRequestList } from "../state/pullRequests";
import {
  useEnvironmentScope,
  useEnvironmentsPermittedBy,
  useEnvironmentsWithScope,
} from "../state/session";
import { workMapSnapshot } from "../state/workMap";
import { useToolSidebarStore } from "../toolSidebarStore";
import { useGlobalViewEnvironmentId } from "./globalViewEnvironment";
import { WorkActivitySummary, WorkMapView } from "./WorkMapView";
import type { ViewHost, ViewTarget } from "./viewRegistry";

const PullRequestsTool = lazy(async () => ({
  default: (await import("../components/pullRequest/PullRequestsPage")).PullRequestsTool,
}));

const WORK_TAB_LABELS: Record<WorkTab, string> = {
  "work-map:map": "Map",
  "work-map:activity": "Activity",
  "work-map:pull-requests": "Pull requests",
};

/**
 * Which Work tabs this connection may read, in `WORK_TABS` order. Pull requests needs a server
 * that has sent its config and grants orchestration reads, which the server requires to list them.
 */
function useWorkTabAccess(thread: ScopedThreadRef | null) {
  const environmentId = useGlobalViewEnvironmentId(thread);
  const { environments } = useEnvironments();
  const mapEnvironments = useEnvironmentsPermittedBy(environments, workMapSnapshot.permissionAtom);
  const canReadActivity = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const pullRequestEnvironments = useEnvironmentsWithScope(
    environments.filter((environment) => environment.serverConfig !== null),
    AuthOrchestrationReadScope,
  );
  return {
    allowed: [mapEnvironments.size > 0, canReadActivity, pullRequestEnvironments.size > 0],
    pullRequestEnvironments,
  };
}

/**
 * The open pull requests the Pull requests page last read, from its kept answer. It starts no
 * request, so the count is absent until the page has read the list once.
 */
function PullRequestCount({
  environmentIds,
}: {
  environmentIds: ReadonlySet<ScopedThreadRef["environmentId"]>;
}) {
  const kept = restoredPullRequestList(
    [...environmentIds].map((environmentId) => ({
      environmentId,
      input: OPEN_PULL_REQUESTS_FIRST_PAGE,
    })),
  );
  if (!kept) return null;
  return (
    <span className="tabular-nums">
      {kept.entries.length}
      {kept.truncated ? "+" : ""}
    </span>
  );
}

/** The Work tool's tab strip, shared by its hosts and the Pull requests page. */
export function WorkTabStrip({
  tab,
  thread,
  onSelect,
}: {
  /** The selected tab; the page that shows it keeps it enabled while access is still loading. */
  tab: WorkTab | undefined;
  thread: ScopedThreadRef | null;
  onSelect: (tab: WorkTab) => void;
}) {
  const { allowed, pullRequestEnvironments } = useWorkTabAccess(thread);
  return (
    <div className="shrink-0 px-2.5 py-2">
      <ToggleGroup
        aria-label="Work tabs"
        size="segmented-compact"
        className="w-full *:flex-1"
        value={tab ? [tab] : []}
        onValueChange={(values) => {
          const next = workTab(values[0]);
          if (next) onSelect(next);
        }}
      >
        {WORK_TABS.map((id, index) => (
          <Toggle key={id} value={id} disabled={id !== tab && !allowed[index]}>
            {WORK_TAB_LABELS[id]}
            {id === "work-map:pull-requests" && allowed[index] ? (
              <PullRequestCount environmentIds={pullRequestEnvironments} />
            ) : null}
          </Toggle>
        ))}
      </ToggleGroup>
    </div>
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
  const preferredTab = host === "panel" ? panelTab : (selectedTab ?? WORK_TABS[0]);
  const thread = target.threadRef;
  const { allowed } = useWorkTabAccess(thread);
  const tab = allowed[WORK_TABS.indexOf(preferredTab)]
    ? preferredTab
    : WORK_TABS.find((_, index) => allowed[index]);

  function selectTab(value: WorkTab) {
    if (host === "panel")
      useToolSidebarStore.getState().dispatch({ type: "selectWorkTab", tab: value });
    else onWorkTabChange?.(value);
  }

  return (
    <section aria-label="Work" className="flex min-h-0 min-w-0 flex-1 flex-col">
      <WorkTabStrip tab={tab} thread={thread} onSelect={selectTab} />
      {tab === "work-map:map" ? <WorkMapView width={width} /> : null}
      {tab === "work-map:activity" ? (
        <WorkActivity
          key={thread ? `${thread.environmentId}:${thread.threadId}` : null}
          thread={thread}
        />
      ) : null}
      {tab === "work-map:pull-requests" ? (
        <Suspense fallback={null}>
          <PullRequestsTool />
        </Suspense>
      ) : null}
      {tab === undefined ? (
        <p className="p-3 text-sm text-muted-foreground">Work is unavailable on this connection.</p>
      ) : null}
    </section>
  );
}

function WorkActivity({ thread }: { thread: ScopedThreadRef | null }) {
  const canReadMap = useAtomValue(workMapSnapshot.permissionAtom(thread?.environmentId ?? null));
  return thread ? (
    <section aria-label="Activity" className="flex min-h-0 flex-1 flex-col overflow-auto">
      {canReadMap ? <WorkActivitySummary thread={thread} /> : null}
      <ThreadTimelineView threadRef={thread} />
    </section>
  ) : (
    <p className="p-3 text-sm text-muted-foreground">Open a thread to see its activity.</p>
  );
}
