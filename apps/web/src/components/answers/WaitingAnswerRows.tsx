import { scopedThreadKey } from "@weave/client-runtime/environment";
import type { ScopedThreadRef, TrackedAnswerWaitingRow } from "@weave/contracts";
import { useState } from "react";
import { flushSync } from "react-dom";

import { turnAgeOf } from "../../state/userTurnAges.logic";
import { CardStatusBadge } from "../questions/QuestionStatusBadge";
import { revealAnswerInChat, revealTrackedMessageInChat } from "../questions/questionReveal";
import { Button } from "../ui/button";
import { keepFocusInList } from "../waiting/keepFocusInList";
import { TurnAgeLabel, TURN_AGE_ROW_SLOT } from "../waiting/TurnAgeLabel";
import { WaitingAnswerIcon } from "../waiting/waitingKindIcon";
import { useTrackedAsks, useUpdateTrackedAsk } from "./trackedAnswers-web-state";

export function WaitingAnswerRows({
  threadRef,
  rows,
  heading = true,
  turnAges,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly rows: ReadonlyArray<TrackedAnswerWaitingRow>;
  /** Off where a surrounding title already says these are answers. */
  readonly heading?: boolean;
  /** From `useUserTurnAges`: since the latest answer, or the ask while one is owed. */
  readonly turnAges: ReadonlyMap<string, number>;
}) {
  const asks = useTrackedAsks(threadRef);
  const { canUpdate, submit } = useUpdateTrackedAsk(threadRef);
  const [pending, setPending] = useState<string | null>(null);
  if (rows.length === 0) return null;
  const open = (row: TrackedAnswerWaitingRow) => {
    const ask = asks.find((entry) => entry.id === row.ref);
    if (!ask) return;
    const key = scopedThreadKey(threadRef);
    const latest = ask.answers.at(-1);
    if (row.state === "answered" && latest) revealAnswerInChat(key, ask.id, latest.n);
    else revealTrackedMessageInChat(key, ask.askedInMessageId);
  };
  const close = async (id: string, from: HTMLElement) => {
    const restoreFocus = keepFocusInList(from);
    setPending(id);
    const closed = await submit({ threadId: threadRef.threadId, id, action: "close" });
    // Every Got it waits on the pending one, so they enable before focus moves to the next.
    flushSync(() => setPending(null));
    if (closed) restoreFocus?.();
  };
  return (
    <section aria-label="Answers" className="min-w-0 space-y-1">
      {heading ? <h3 className="text-xs font-medium text-muted-foreground">Answers</h3> : null}
      <ul className="min-w-0 space-y-0.5">
        {rows.map((row) => (
          <li key={row.ref} data-waiting-row className="flex min-w-0 items-center gap-1.5">
            <div className="min-w-0 flex-1 [&>button]:max-w-full">
              <Button
                size="xs"
                variant="ghost-muted"
                disabled={!asks.some((ask) => ask.id === row.ref)}
                onClick={() => open(row)}
                title={row.title}
              >
                <WaitingAnswerIcon aria-hidden="true" />
                <strong>{row.ref}</strong>
                <span className="min-w-0 truncate text-left">{row.title}</span>
              </Button>
            </div>
            <TurnAgeLabel
              turns={turnAgeOf(turnAges, threadRef, row.since)}
              className={TURN_AGE_ROW_SLOT}
            />
            <div className="hidden shrink-0 @min-[37.5rem]:block">
              <CardStatusBadge
                variant="outline"
                help={
                  row.state === "answered"
                    ? "The answer is ready to read."
                    : "The agent owes an answer."
                }
                label={{ answered: "Answered", owed: "Owed", queued: "Queued" }[row.state]}
              />
            </div>
            {row.state === "answered" ? (
              <Button
                size="xs"
                disabled={!canUpdate || pending !== null}
                aria-label={`Got it ${row.ref}`}
                onClick={(event) => void close(row.ref, event.currentTarget)}
              >
                Got it
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
