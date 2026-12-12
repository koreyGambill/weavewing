import type { ScopedThreadRef } from "@weave/contracts";
import type { ReactNode } from "react";
import { DecisionsView } from "../components/decisions/DecisionsView";
import { ThreadBriefEditor } from "../components/reviews/ThreadBriefEditor";
import { ThreadTodosView } from "../components/reviews/ThreadListView";
import { ThreadRecordView } from "../components/threadRecord/ThreadRecordView";
import {
  ThreadArtifacts,
  ThreadDetailsSlot,
  ThreadEnvironments,
  ThreadInspect,
  ThreadLinks,
} from "../components/ThreadToolViews";
import type { DetailsHostKind, ThreadViewId } from "../components/ToolSidebar.logic";
import { Empty, EmptyDescription } from "../components/ui/empty";
import { ViewSection, ViewSectionGroup } from "./ViewSection";
import type { ViewSlots, ViewTarget } from "./viewRegistry";

/**
 * A thread view's content for its target. It renders only from what its host passes, so every
 * host shows the same view. Merged views stack their parts as sections that load as they show.
 */
export function ThreadViewBody({
  view,
  title,
  target,
  slots,
  host,
}: {
  view: ThreadViewId;
  title: string;
  target: ViewTarget;
  slots: ViewSlots;
  host: DetailsHostKind;
}) {
  const { threadRef, draft } = target;
  return (
    <section aria-label={title} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-auto">
      {threadRef ? (
        <ThreadViewContent view={view} threadRef={threadRef} slots={slots} host={host} />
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
  slots,
  host,
}: {
  view: ThreadViewId;
  threadRef: ScopedThreadRef;
  slots: ViewSlots;
  host: DetailsHostKind;
}) {
  switch (view) {
    case "checklist":
      return <ThreadTodosView threadRef={threadRef} />;
    case "thread-record":
      return (
        <ThreadRecordView
          key={`${threadRef.environmentId}:${threadRef.threadId}`}
          threadRef={threadRef}
        />
      );
    case "decisions":
      return (
        <DecisionsView
          key={`${threadRef.environmentId}:${threadRef.threadId}`}
          threadRef={threadRef}
        />
      );
    case "artifacts":
      return (
        <div className="px-2.5 py-2.5">
          <ThreadArtifacts threadRef={threadRef} />
        </div>
      );
    case "links":
      return (
        <ThreadLinks
          key={`${threadRef.environmentId}:${threadRef.threadId}`}
          threadRef={threadRef}
          followsPanelReveal={host === "panel"}
        />
      );
    case "details":
      return (
        <ViewSectionGroup
          followsPanelReveal={host === "panel"}
          order={["details:thread", "details:environments", "details:brief", "details:inspect"]}
        >
          <ViewSection id="details:thread" title="Thread">
            {() => (
              <ThreadDetailsSlot threadRef={threadRef} detailsRef={slots.setDetails} host={host} />
            )}
          </ViewSection>
          <ViewSection id="details:environments" title="Environments">
            {() => (
              <Padded>
                <ThreadEnvironments threadRef={threadRef} />
              </Padded>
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
