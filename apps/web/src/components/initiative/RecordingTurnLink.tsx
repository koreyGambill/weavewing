import { Link } from "@tanstack/react-router";
import type { MessageId, ScopedThreadRef } from "@weave/contracts";
import type { ReactNode } from "react";

import { messageRevealNavigation } from "../../lib/assistantCitationNavigation";
import { useRevealFlagSource } from "../flags/threadFlags-web-state";
import { isPlainClick } from "../ThreadOpenLink";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

/**
 * Opens a message in its thread, in place, in a tile or on its route, as a flag's source opens.
 * Its href reveals the same message, so a modified click or a copied link still reaches it.
 */
export function MessageRevealLink({
  thread,
  messageId,
  children,
  tooltip,
}: {
  thread: ScopedThreadRef;
  messageId: MessageId;
  children: ReactNode;
  tooltip: ReactNode;
}) {
  const reveal = useRevealFlagSource();
  const { to, params, hash } = messageRevealNavigation(
    thread.environmentId,
    thread.threadId,
    messageId,
  );
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Link
            className="hover:underline"
            to={to}
            params={params}
            hash={hash}
            onClick={(event) => {
              if (!isPlainClick(event)) return;
              event.preventDefault();
              reveal(thread, { messageId });
            }}
          >
            {children}
          </Link>
        }
      />
      <TooltipPopup>{tooltip}</TooltipPopup>
    </Tooltip>
  );
}

/** The message that started the turn in which a history entry was recorded. */
export function RecordingTurnLink({
  thread,
  messageId,
}: {
  thread: ScopedThreadRef;
  messageId: MessageId;
}) {
  return (
    <MessageRevealLink
      thread={thread}
      messageId={messageId}
      tooltip="Opens the message that started the turn in which this was recorded. A decision or result may come later in that turn."
    >
      Recording turn
    </MessageRevealLink>
  );
}
