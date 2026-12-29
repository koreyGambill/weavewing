import type { ScopedThreadRef } from "@weave/contracts";
import type { DraftId } from "../composerDraftStore";
import { ThreadTodosView } from "../components/reviews/ThreadListView";
import { ThreadInspect } from "../components/ThreadToolViews";
import type {
  ContextTab,
  DetailsHostKind,
  LibraryTab,
  ThreadViewId,
} from "../components/ToolSidebar.logic";
import { Empty, EmptyDescription } from "../components/ui/empty";
import { ContextView, useConsumeContextReveal } from "./ContextView";
import { LibraryView } from "./LibraryView";
import type { ViewTarget } from "./viewRegistry";

/**
 * A thread view's content for its target. It renders only from what its host passes, so every
 * host shows the same view.
 */
export function ThreadViewBody({
  view,
  title,
  target,
  host,
  tileId,
  threadless = false,
  libraryTab,
  onLibraryTabChange,
  contextTab,
  onContextTabChange,
}: {
  view: ThreadViewId;
  title: string;
  target: ViewTarget;
  host: DetailsHostKind;
  tileId?: string | undefined;
  threadless?: boolean | undefined;
  libraryTab?: LibraryTab | undefined;
  onLibraryTabChange?: ((tab: LibraryTab) => void) | undefined;
  contextTab?: ContextTab | undefined;
  onContextTabChange?: ((tab: ContextTab) => void) | undefined;
}) {
  const { threadRef, draft } = target;
  return (
    <section aria-label={title} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-auto">
      {threadRef ? (
        <ThreadViewContent
          view={view}
          threadRef={threadRef}
          host={host}
          tileId={tileId}
          threadless={threadless}
          libraryTab={libraryTab}
          onLibraryTabChange={onLibraryTabChange}
          contextTab={contextTab}
          onContextTabChange={onContextTabChange}
        />
      ) : view === "details" && draft ? (
        <DraftContext threadRef={draft.threadRef} draftId={draft.draftId} host={host} />
      ) : (
        <Empty size="compact">
          <EmptyDescription>Open a thread to see its {title.toLowerCase()}.</EmptyDescription>
        </Empty>
      )}
    </section>
  );
}

/** A draft has no thread or brief yet, so its Context is only the composer's usage. */
function DraftContext({
  threadRef,
  draftId,
  host,
}: {
  threadRef: ScopedThreadRef;
  draftId: DraftId;
  host: DetailsHostKind;
}) {
  useConsumeContextReveal(host);
  return <ThreadInspect threadRef={threadRef} draftId={draftId} />;
}

function ThreadViewContent({
  view,
  threadRef,
  host,
  tileId,
  threadless,
  libraryTab,
  onLibraryTabChange,
  contextTab,
  onContextTabChange,
}: {
  view: ThreadViewId;
  threadRef: ScopedThreadRef;
  host: DetailsHostKind;
  tileId: string | undefined;
  threadless: boolean;
  libraryTab: LibraryTab | undefined;
  onLibraryTabChange: ((tab: LibraryTab) => void) | undefined;
  contextTab: ContextTab | undefined;
  onContextTabChange: ((tab: ContextTab) => void) | undefined;
}) {
  switch (view) {
    case "checklist":
      return <ThreadTodosView threadRef={threadRef} />;
    case "links":
      return (
        <LibraryView
          threadRef={threadRef}
          host={host}
          tileId={tileId}
          threadless={threadless}
          tab={libraryTab}
          onTabChange={onLibraryTabChange}
        />
      );
    case "details":
      return (
        <ContextView
          threadRef={threadRef}
          host={host}
          tab={contextTab}
          onTabChange={onContextTabChange}
        />
      );
  }
}
