import { Tabs } from "@base-ui/react/tabs";
import type { ScopedThreadRef } from "@weave/contracts";
import { latestProviderTurnContextBreakdown } from "@weave/client-runtime/state/context-window";
import {
  ChartPieIcon,
  MessagesSquareIcon,
  NotebookPenIcon,
  ScrollTextIcon,
  WrenchIcon,
} from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import { ThreadToolsPanel, useThreadToolsSource } from "../components/chat/ComposerToolsControl";
import { DecisionsView } from "../components/decisions/DecisionsView";
import { ThreadBriefEditor } from "../components/reviews/ThreadBriefEditor";
import { ThreadDetailsSlot, ThreadInspect, ThreadSummary } from "../components/ThreadToolViews";
import {
  contextTab,
  DEFAULT_CONTEXT_TAB,
  type ContextTab,
  type DetailsHostKind,
} from "../components/ToolSidebar.logic";
import { Empty, EmptyDescription } from "../components/ui/empty";
import { cn } from "../lib/utils";
import { useQuietThreadProjection } from "../state/entities";
import { useToolSidebarStore } from "../toolSidebarStore";
import { ContextSources } from "./ContextSources";
import { VIEW_TAB_CLASS, VIEW_TAB_LIST_CLASS } from "./viewTabs";

const PANEL_CLASS =
  "flex min-h-0 min-w-0 flex-1 flex-col overflow-auto outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

/**
 * One thread's Context: the thread's details, its brief, its overrides and any permanent guidance
 * still in force, its context usage and its tools. The side panel
 * remembers its tab and follows reveals; a tile names its own. The editor keeps its unsaved brief, but only
 * a visible Thread tab can host the conversation's details.
 */
export function ContextView({
  threadRef,
  host,
  tab: tileTab,
  onTabChange,
}: {
  threadRef: ScopedThreadRef;
  host: DetailsHostKind;
  tab?: ContextTab | undefined;
  onTabChange?: ((tab: ContextTab) => void) | undefined;
}) {
  const panelTab = useToolSidebarStore((state) => state.contextTab);
  const tab = host === "panel" ? panelTab : (tileTab ?? DEFAULT_CONTEXT_TAB);
  useConsumeContextReveal(host);

  const threadKey = `${threadRef.environmentId}:${threadRef.threadId}`;
  const [visited, setVisited] = useState({ threadKey, tabs: new Set([tab]) });
  if (visited.threadKey !== threadKey) {
    setVisited({ threadKey, tabs: new Set([tab]) });
  } else if (!visited.tabs.has(tab)) {
    setVisited({ threadKey, tabs: new Set([...visited.tabs, tab]) });
  }
  const shows = (id: ContextTab) =>
    id === tab || (visited.threadKey === threadKey && visited.tabs.has(id));

  function selectTab(value: unknown) {
    const next = contextTab(value);
    if (!next || next === tab) return;
    if (host === "panel")
      useToolSidebarStore.getState().dispatch({ type: "selectContextTab", tab: next });
    else onTabChange?.(next);
  }

  return (
    <Tabs.Root
      value={tab}
      onValueChange={selectTab}
      className="flex min-h-0 min-w-0 flex-1 flex-col"
    >
      <div className="@container/context-tabs shrink-0 px-2.5 pt-2 pb-1.5">
        <Tabs.List
          aria-label="Context tabs"
          className={cn(
            VIEW_TAB_LIST_CLASS,
            "@max-[27rem]/context-tabs:[&_svg]:hidden @max-[21rem]/context-tabs:[&_[role=tab]]:px-1",
          )}
        >
          <Tabs.Tab
            value="details:thread"
            data-view-tab="details:thread"
            className={VIEW_TAB_CLASS}
          >
            <MessagesSquareIcon aria-hidden />
            Thread
          </Tabs.Tab>
          <Tabs.Tab value="details:brief" data-view-tab="details:brief" className={VIEW_TAB_CLASS}>
            <NotebookPenIcon aria-hidden />
            Brief
          </Tabs.Tab>
          <Tabs.Tab
            value="details:instructions"
            data-view-tab="details:instructions"
            className={VIEW_TAB_CLASS}
          >
            <ScrollTextIcon aria-hidden />
            Overrides
          </Tabs.Tab>
          <Tabs.Tab
            value="details:inspect"
            data-view-tab="details:inspect"
            className={VIEW_TAB_CLASS}
          >
            <ChartPieIcon aria-hidden />
            Usage
          </Tabs.Tab>
          <Tabs.Tab value="details:tools" data-view-tab="details:tools" className={VIEW_TAB_CLASS}>
            <WrenchIcon aria-hidden />
            Tools
          </Tabs.Tab>
        </Tabs.List>
      </div>
      <ContextPanel value="details:thread" shown={tab === "details:thread"}>
        <ThreadDetailsSlot
          threadRef={threadRef}
          part="context"
          host={host}
          fallback={<ThreadSummary threadRef={threadRef} />}
        />
      </ContextPanel>
      <ContextPanel value="details:brief" shown={shows("details:brief")}>
        <div key={threadKey} className="space-y-3 px-2.5 pt-1 pb-3">
          <ThreadBriefEditor threadRef={threadRef} />
          <ContextSources threadRef={threadRef} active={tab === "details:brief"} />
        </div>
      </ContextPanel>
      <ContextPanel value="details:instructions" shown={shows("details:instructions")}>
        <DecisionsView
          key={threadKey}
          threadRef={threadRef}
          takesReveals={host === "panel" && tab === "details:instructions"}
        />
      </ContextPanel>
      <ContextPanel value="details:inspect" shown={shows("details:inspect")}>
        <ThreadInspect threadRef={threadRef} />
      </ContextPanel>
      {/* Mounted only while shown, so a hidden tab holds no MCP inventory request. */}
      <ContextPanel value="details:tools" shown={tab === "details:tools"}>
        <ContextTools key={threadKey} threadRef={threadRef} />
      </ContextPanel>
    </Tabs.Root>
  );
}

/** The thread's tools as the Context quick look shows them, sharing its staged switches. */
function ContextTools({ threadRef }: { threadRef: ScopedThreadRef }) {
  const source = useThreadToolsSource(threadRef);
  const projection = useQuietThreadProjection(source ? threadRef : null)?.projection;
  const measured = latestProviderTurnContextBreakdown(
    projection?.providerTurns ?? [],
    projection?.providerThreads.find(
      (thread) => thread.id === projection.thread.activeProviderThreadId,
    ),
  );
  if (source === undefined)
    return (
      <Empty size="compact">
        <EmptyDescription>Loading tools…</EmptyDescription>
      </Empty>
    );
  if (source === null)
    return (
      <Empty size="compact">
        <EmptyDescription>
          This thread has no tools to change here. Per-thread tools need a Claude thread or tools
          managed in Settings, on a server that supports them.
        </EmptyDescription>
      </Empty>
    );
  return (
    <div className="pt-1">
      <ThreadToolsPanel source={source} measured={measured} />
    </div>
  );
}

function ContextPanel({
  value,
  shown,
  children,
}: {
  value: ContextTab;
  shown: boolean;
  children: ReactNode;
}) {
  if (!shown) return null;
  return (
    <Tabs.Panel value={value} keepMounted className={PANEL_CLASS}>
      {children}
    </Tabs.Panel>
  );
}

/**
 * Releases a side panel request for one of Context's tabs. The side area already selected the
 * tab when the request was made, so only the request is left to clear.
 */
export function useConsumeContextReveal(host: DetailsHostKind) {
  const requested = useToolSidebarStore((state) =>
    host === "panel" && state.view === "details" ? (contextTab(state.revealSection) ?? null) : null,
  );
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- a reveal request stays pending until the view showing its tab releases it
  useEffect(() => {
    if (requested) useToolSidebarStore.getState().consumeRevealSection(requested);
  }, [requested]);
}
