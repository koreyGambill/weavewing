import { AuthOrchestrationOperateScope, type ScopedThreadRef } from "@weave/contracts";
import { type ReactNode, useState } from "react";

import { formatAssistantCitationForComposer } from "../../composer-logic";
import { useComposerDraftStore } from "../../composerDraftStore";
import { useEnvironmentScope } from "../../state/session";
import { AssistantSelectionToolbar } from "../chat/AssistantSelectionToolbar";
import { useQueuedRunEditTarget } from "../chat/useQueuedRunEdit";
import { toastManager } from "../ui/toast";

/**
 * A card shown outside its thread's chat, whose text can be quoted there too. The quote goes to
 * the message box of the card's own thread, which may not be the one on screen, so a line says so.
 */
export function QuotableDetail({
  threadRef,
  threadTitle,
  onShow,
  children,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly threadTitle: string;
  /** Shows the message box that took the quote. */
  readonly onShow: () => void;
  readonly children: ReactNode;
}) {
  const [viewport, setViewport] = useState<HTMLElement | null>(null);
  const canSend = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope);
  // While a queued message is being edited, the message box shows that edit's draft.
  const target = useQueuedRunEditTarget(threadRef) ?? threadRef;
  return (
    <div ref={setViewport} data-assistant-citation-viewport="true">
      <AssistantSelectionToolbar
        viewport={viewport}
        inFlow
        threadRef={threadRef}
        onCite={(citation) => {
          if (!canSend) {
            toastManager.add({
              type: "warning",
              title: "Not quoted",
              description: "This connection can read this thread but not send to it.",
            });
            return false;
          }
          const store = useComposerDraftStore.getState();
          const prompt = store.getComposerDraft(target)?.prompt ?? "";
          const gap = prompt === "" || /\s$/.test(prompt) ? "" : " ";
          store.setPrompt(target, `${prompt}${gap}${formatAssistantCitationForComposer(citation)}`);
          // One line per thread, replaced by each quote, so several never stack.
          toastManager.add({
            id: `quote:${threadRef.environmentId}:${threadRef.threadId}`,
            type: "success",
            title: `Quoted in ${threadTitle}`,
            description: "It goes with your next message there.",
            actionProps: { children: "Show", onClick: onShow },
          });
          return true;
        }}
      />
      {children}
    </div>
  );
}
