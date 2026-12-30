import type { ScopedThreadRef } from "@weave/contracts";
import { type ReactNode, useState } from "react";

import { AssistantSelectionToolbar } from "../chat/AssistantSelectionToolbar";
import { useQuoteIntoThread } from "../chat/quoteIntoThread";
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
  const quote = useQuoteIntoThread(threadRef);
  return (
    <div ref={setViewport} data-assistant-citation-viewport="true">
      <AssistantSelectionToolbar
        viewport={viewport}
        inFlow
        threadRef={threadRef}
        onCite={(citation) => {
          if (!quote(citation)) return false;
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
