import { useAtomValue } from "@effect/atom-react";
import { AuthOrchestrationReadScope, type ScopedThreadRef } from "@weave/contracts";
import { lazy, Suspense, type ReactNode } from "react";

import { ThreadTimelineView } from "../components/ThreadTimelineView";
import { WORK_TABS, workTab, type WorkTab } from "../components/ToolSidebar.logic";
import { Toggle, ToggleGroup } from "../components/ui/toggle-group";
import { useEnvironments } from "../state/environments";
import { environmentSummaries } from "../state/presentation";
import { usePullRequestList } from "../state/pullRequests";
import { useEnvironmentScope, useEnvironmentsPermittedBy } from "../state/session";
import { workMapSnapshot } from "../state/workMap";
import { useToolSidebarStore } from "../toolSidebarStore";
import { useGlobalViewEnvironmentId } from "./globalViewEnvironment";
import { WorkActivitySummary, WorkMapView } from "./WorkMapView";
import type { ViewHost, ViewTarget } from "./viewRegistry";

const PullRequestsTool = lazy(async () => ({
  default: (await import("../components/pullRequest/PullRequestsPage")).PullRequestsTool,
}));

const LABELS: Record<WorkTab, string> = {
  "work-map:map": "Map",
  "work-map:activity": "Activity",
  "work-map:pull-requests": "Pull requests",
};

function PullRequestCount() {
  const { environments } = useEnvironments();
  const list = usePullRequestList(
    environments
      .filter((environment) => environment.serverConfig !== null)
      .map(({ environmentId }) => ({
        environmentId,
        input: { state: "open", limit: 100 },
      })),
  );
  if (!list.data) return null;
  return (
    <span className="tabular-nums">
      {list.data.entries.length}
      {list.data.truncated ? "+" : ""}
    </span>
  );
}

export function WorkView({
  target,
  width,
  host,
  workTab: selectedTab,
  onWorkTabChange,
  pullRequests,
}: {
  target: ViewTarget;
  width: number;
  host: ViewHost;
  workTab?: WorkTab;
  onWorkTabChange?: (tab: WorkTab) => void;
  pullRequests?: ReactNode;
}) {
  const panelTab = useToolSidebarStore((state) => state.workTab);
  const preferredTab = host === "panel" ? panelTab : (selectedTab ?? WORK_TABS[0]);
  const environmentId = useGlobalViewEnvironmentId(target.threadRef);
  const { environments } = useEnvironments();
  const mapEnvironments = useEnvironmentsPermittedBy(environments, workMapSnapshot.permissionAtom);
  const canReadMap = mapEnvironments.size > 0;
  const canReadActivity = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const canReadPullRequests = useAtomValue(environmentSummaries.pullRequestsSupportedAtom);
  const allowed = [canReadMap, canReadActivity, canReadPullRequests];
  const tab = allowed[WORK_TABS.indexOf(preferredTab)]
    ? preferredTab
    : WORK_TABS.find((_, index) => allowed[index]);
  const thread = target.threadRef;

  function selectTab(value: WorkTab) {
    if (host === "panel")
      useToolSidebarStore.getState().dispatch({ type: "selectWorkTab", tab: value });
    else onWorkTabChange?.(value);
  }

  return (
    <section aria-label="Work" className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="shrink-0 px-2.5 py-2">
        <ToggleGroup
          aria-label="Work tabs"
          size="segmented-compact"
          className="w-full *:flex-1"
          value={tab ? [tab] : []}
          onValueChange={(values) => {
            const next = workTab(values[0]);
            if (next) selectTab(next);
          }}
        >
          {WORK_TABS.map((id, index) => (
            <Toggle key={id} value={id} disabled={!allowed[index]}>
              {LABELS[id]}
              {id === "work-map:pull-requests" && canReadPullRequests ? <PullRequestCount /> : null}
            </Toggle>
          ))}
        </ToggleGroup>
      </div>
      {tab === "work-map:map" ? <WorkMapView width={width} /> : null}
      {tab === "work-map:activity" ? (
        <WorkActivity
          key={thread ? `${thread.environmentId}:${thread.threadId}` : null}
          thread={thread}
        />
      ) : null}
      {tab === "work-map:pull-requests"
        ? (pullRequests ?? (
            <Suspense fallback={null}>
              <PullRequestsTool />
            </Suspense>
          ))
        : null}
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
