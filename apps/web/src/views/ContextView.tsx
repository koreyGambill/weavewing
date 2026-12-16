import { Tabs } from "@base-ui/react/tabs";
import type { ScopedThreadRef } from "@weave/contracts";
import { ChartPieIcon, MessagesSquareIcon, NotebookPenIcon, ScrollTextIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import { DecisionsView } from "../components/decisions/DecisionsView";
import { ThreadBriefEditor } from "../components/reviews/ThreadBriefEditor";
import { ThreadDetailsSlot, ThreadInspect, ThreadSummary } from "../components/ThreadToolViews";
import {
  contextTab,
  DEFAULT_CONTEXT_TAB,
  type ContextTab,
  type DetailsHostKind,
} from "../components/ToolSidebar.logic";
import { cn } from "../lib/utils";
import { useToolSidebarStore } from "../toolSidebarStore";
import { VIEW_TAB_CLASS, VIEW_TAB_LIST_CLASS } from "./viewTabs";

const PANEL_CLASS =
  "flex min-h-0 min-w-0 flex-1 flex-col overflow-auto outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

/**
 * One thread's Context: the thread's details, its brief, its overrides and any permanent guidance
 * still in force, and its context usage. The side panel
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
            "w-full flex-wrap *:flex-auto @max-[23rem]/context-tabs:[&_svg]:hidden",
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
        <div className="px-2.5 pt-1 pb-3">
          <ThreadBriefEditor key={threadKey} threadRef={threadRef} />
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
    </Tabs.Root>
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
