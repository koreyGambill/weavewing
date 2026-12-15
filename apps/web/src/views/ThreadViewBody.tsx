import type { ScopedThreadRef } from "@weave/contracts";
import type { ReactNode } from "react";
import { ThreadBriefEditor } from "../components/reviews/ThreadBriefEditor";
import { ThreadTodosView } from "../components/reviews/ThreadListView";
import { ThreadDetailsSlot, ThreadInspect, ThreadSummary } from "../components/ThreadToolViews";
import type { DetailsHostKind, LibraryTab, ThreadViewId } from "../components/ToolSidebar.logic";
import { Empty, EmptyDescription } from "../components/ui/empty";
import { LibraryView } from "./LibraryView";
import { ViewSection, ViewSectionGroup } from "./ViewSection";
import type { ViewTarget } from "./viewRegistry";

/**
 * A thread view's content for its target. It renders only from what its host passes, so every
 * host shows the same view. Merged views stack their parts as sections that load as they show.
 */
export function ThreadViewBody({
  view,
  title,
  target,
  host,
  libraryTab,
  onLibraryTabChange,
}: {
  view: ThreadViewId;
  title: string;
  target: ViewTarget;
  host: DetailsHostKind;
  libraryTab?: LibraryTab | undefined;
  onLibraryTabChange?: ((tab: LibraryTab) => void) | undefined;
}) {
  const { threadRef, draft } = target;
  return (
    <section aria-label={title} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-auto">
      {threadRef ? (
        <ThreadViewContent
          view={view}
          threadRef={threadRef}
          host={host}
          libraryTab={libraryTab}
          onLibraryTabChange={onLibraryTabChange}
        />
      ) : view === "details" && draft ? (
        <ViewSection id="details:inspect" title="Context and usage">
          {() => <ThreadInspect threadRef={draft.threadRef} draftId={draft.draftId} />}
        </ViewSection>
      ) : (
        <Empty size="compact">
          <EmptyDescription>Open a thread to see its {title.toLowerCase()}.</EmptyDescription>
        </Empty>
      )}
    </section>
  );
}

function Padded({ children }: { children: ReactNode }) {
  return <div className="px-2.5 pt-1 pb-3">{children}</div>;
}

function ThreadViewContent({
  view,
  threadRef,
  host,
  libraryTab,
  onLibraryTabChange,
}: {
  view: ThreadViewId;
  threadRef: ScopedThreadRef;
  host: DetailsHostKind;
  libraryTab: LibraryTab | undefined;
  onLibraryTabChange: ((tab: LibraryTab) => void) | undefined;
}) {
  switch (view) {
    case "checklist":
      return <ThreadTodosView threadRef={threadRef} />;
    case "links":
      return (
        <LibraryView
          threadRef={threadRef}
          host={host}
          tab={libraryTab}
          onTabChange={onLibraryTabChange}
        />
      );
    case "details":
      return (
        <ViewSectionGroup
          followsPanelReveal={host === "panel"}
          order={["details:thread", "details:brief", "details:inspect"]}
        >
          <ViewSection id="details:thread" title="Thread">
            {() => (
              <ThreadDetailsSlot
                threadRef={threadRef}
                part="context"
                host={host}
                fallback={<ThreadSummary threadRef={threadRef} />}
              />
            )}
          </ViewSection>
          <ViewSection id="details:brief" title="Thread brief">
            {() => (
              <Padded>
                <ThreadBriefEditor
                  key={`${threadRef.environmentId}:${threadRef.threadId}`}
                  threadRef={threadRef}
                />
              </Padded>
            )}
          </ViewSection>
          <ViewSection id="details:inspect" title="Context and usage">
            {() => <ThreadInspect threadRef={threadRef} />}
          </ViewSection>
        </ViewSectionGroup>
      );
  }
}
