import { threadQuestionNoteWithoutImageMarkers } from "@weave/client-runtime/state/thread-questions";
import type { ScopedThreadRef, ThreadQuestionSentNote } from "@weave/contracts";
import { useState } from "react";

import { RelativeTime } from "~/components/RelativeTime";
import { useClientSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { formatFullTimestamp } from "~/timestampFormat";
import { revealItemReference } from "../chat/questionReferenceReveal";
import { InlineButton } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

const DELIVERY: Record<ThreadQuestionSentNote["delivery"], string> = {
  sent: "Sent",
  received: "Received by the agent",
  unsent: "Not sent",
};

// Longer notes start cut to two lines, with a control to read the rest.
const LONG_NOTE_CHARS = 140;

/** The notes the user sent about a question with their messages, oldest first. */
export function QuestionSentNotes({
  threadRef,
  questionId,
  notes,
  openInThread,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly questionId: string;
  readonly openInThread?: ((reveal: () => void) => void) | undefined;
  readonly notes: ReadonlyArray<ThreadQuestionSentNote>;
}) {
  if (notes.length === 0) return null;
  return (
    <section aria-label={`Notes sent about ${questionId}`} className="flex flex-col gap-1">
      <h4 className="text-2xs font-medium text-muted-foreground">Sent</h4>
      <ul className="flex flex-col gap-1">
        {notes.map((entry) => (
          <SentNote
            key={entry.messageId}
            note={threadQuestionNoteWithoutImageMarkers(questionId, entry.note)}
            entry={entry}
            // A message that never went out is not in the timeline, so there is nothing to show.
            onShow={
              entry.delivery === "unsent"
                ? null
                : () => {
                    const reveal = () =>
                      revealItemReference(threadRef, {
                        label: questionId,
                        messageId: entry.messageId,
                      });
                    if (openInThread === undefined) reveal();
                    else openInThread(reveal);
                  }
            }
          />
        ))}
      </ul>
    </section>
  );
}

function SentNote({
  note,
  entry,
  onShow,
}: {
  readonly note: string;
  readonly entry: ThreadQuestionSentNote;
  readonly onShow: (() => void) | null;
}) {
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const [expanded, setExpanded] = useState(false);
  const long = note.length > LONG_NOTE_CHARS || note.includes("\n");
  return (
    <li className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs">
      <p
        className={cn(
          "min-w-0 flex-[1_1_12rem] whitespace-pre-wrap wrap-anywhere",
          long && !expanded && "line-clamp-2",
        )}
      >
        {note}
      </p>
      <span className="flex shrink-0 items-baseline gap-2 text-muted-foreground">
        {long ? (
          <InlineButton
            tone="muted"
            aria-expanded={expanded}
            onClick={() => setExpanded((v) => !v)}
          >
            {expanded ? "less" : "more"}
          </InlineButton>
        ) : null}
        <span>{DELIVERY[entry.delivery]}</span>
        <Tooltip>
          <TooltipTrigger render={<span className="tabular-nums" />}>
            <RelativeTime timestamp={entry.sentAt} />
          </TooltipTrigger>
          <TooltipPopup side="top">
            {formatFullTimestamp(entry.sentAt, timestampFormat)}
          </TooltipPopup>
        </Tooltip>
        {onShow === null ? null : (
          <InlineButton tone="muted" onClick={onShow}>
            Show message
          </InlineButton>
        )}
      </span>
    </li>
  );
}
