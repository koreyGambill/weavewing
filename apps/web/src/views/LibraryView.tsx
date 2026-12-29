import { useAtomValue } from "@effect/atom-react";
import { Tabs } from "@base-ui/react/tabs";
import type { ScopedThreadRef } from "@weave/contracts";
import { FilesIcon, LinkIcon, SearchIcon } from "lucide-react";

import { IndexedThreadLinks } from "../components/library/IndexedThreadLinks";
import { LibraryList } from "../components/library/LibraryList";
import { SideToolEmpty } from "../components/SideToolFrame";
import { useThreadToolSignals } from "../components/ThreadToolsAttention";
import { ThreadArtifacts, ThreadLinks } from "../components/ThreadToolViews";
import {
  DEFAULT_LIBRARY_TAB,
  libraryTab,
  type DetailsHostKind,
  type LibraryTab,
} from "../components/ToolSidebar.logic";
import { serverEnvironment } from "../state/server";
import { useToolSidebarStore } from "../toolSidebarStore";
import { VIEW_TAB_CLASS, VIEW_TAB_LIST_CLASS } from "./viewTabs";

/**
 * One thread's Library: Links gathers what the thread points to, and Artifacts holds what agents
 * wrote for it. Everything is all of it in one list, for this thread or for every thread. The side
 * panel remembers its tab; a tile names its own. A tile that belongs to no thread shows only
 * Everything, for every thread.
 */
export function LibraryView({
  threadRef,
  host,
  tileId,
  threadless,
  tab: tileTab,
  onTabChange,
}: {
  threadRef: ScopedThreadRef;
  host: DetailsHostKind;
  tileId?: string | undefined;
  threadless: boolean;
  tab?: LibraryTab | undefined;
  onTabChange?: ((tab: LibraryTab) => void) | undefined;
}) {
  const panelTab = useToolSidebarStore((state) => state.libraryTab);
  const tab = host === "panel" ? panelTab : (tileTab ?? DEFAULT_LIBRARY_TAB);
  const { questionCount } = useThreadToolSignals(threadRef);

  function selectTab(value: unknown) {
    const next = libraryTab(value);
    if (!next || next === tab) return;
    if (host === "panel")
      useToolSidebarStore.getState().dispatch({ type: "selectLibraryTab", tab: next });
    else onTabChange?.(next);
  }

  if (threadless) return <LibraryList threadRef={threadRef} tile={tileId ?? null} everyThread />;

  return (
    <Tabs.Root
      value={tab}
      onValueChange={selectTab}
      className="flex min-h-0 min-w-0 flex-1 flex-col"
    >
      <div className="shrink-0 px-2.5 pt-2 pb-1.5">
        <Tabs.List aria-label="Library tabs" className={VIEW_TAB_LIST_CLASS}>
          <Tabs.Tab
            value="links:everything"
            data-view-tab="links:everything"
            className={VIEW_TAB_CLASS}
          >
            <SearchIcon aria-hidden />
            Everything
          </Tabs.Tab>
          <Tabs.Tab value="links:links" data-view-tab="links:links" className={VIEW_TAB_CLASS}>
            <LinkIcon aria-hidden />
            Links
          </Tabs.Tab>
          <Tabs.Tab
            value="links:artifacts"
            data-view-tab="links:artifacts"
            className={VIEW_TAB_CLASS}
          >
            <FilesIcon aria-hidden />
            Artifacts
            {questionCount > 0 ? (
              <span className="min-w-4 rounded-full bg-warning px-1 text-center text-3xs text-black leading-4 tabular-nums">
                {questionCount}
                <span className="sr-only">
                  {questionCount === 1 ? " question to answer" : " questions to answer"}
                </span>
              </span>
            ) : null}
          </Tabs.Tab>
        </Tabs.List>
      </div>
      <Tabs.Panel
        value={tab}
        className="flex min-h-0 min-w-0 flex-1 flex-col overflow-auto outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        {tab === "links:links" ? (
          <LibraryLinks
            key={`${threadRef.environmentId}:${threadRef.threadId}`}
            threadRef={threadRef}
            followsPanelReveal={host === "panel"}
          />
        ) : tab === "links:everything" ? (
          <LibraryList threadRef={threadRef} tile={tileId ?? null} />
        ) : (
          <ThreadArtifacts
            key={`${threadRef.environmentId}:${threadRef.threadId}`}
            threadRef={threadRef}
          />
        )}
      </Tabs.Panel>
    </Tabs.Root>
  );
}

/** Links from the environment's links index, or from the loaded conversation on older servers. */
function LibraryLinks({
  threadRef,
  followsPanelReveal,
}: {
  threadRef: ScopedThreadRef;
  followsPanelReveal: boolean;
}) {
  // Until the server's config arrives it is unknown which list to read, so read neither.
  const indexed = useAtomValue(
    serverEnvironment.configValueAtom(threadRef.environmentId),
    (config) => (config === null ? null : config.environment.capabilities.linksIndex === true),
  );
  if (indexed === null) return <SideToolEmpty icon={<LinkIcon />}>Loading links…</SideToolEmpty>;
  return indexed ? (
    <IndexedThreadLinks threadRef={threadRef} followsPanelReveal={followsPanelReveal} />
  ) : (
    <ThreadLinks threadRef={threadRef} followsPanelReveal={followsPanelReveal} />
  );
}
