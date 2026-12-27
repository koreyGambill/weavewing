import type { ScopedThreadRef } from "@weave/contracts";
import { ArrowDownIcon } from "lucide-react";

import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { composerHoldsQuestionResponse } from "./questionComposer";
import { rowsAfter, type WaitingToolRow } from "./waitingTool.logic";

/**
 * Counts the answers drafted across every listed thread that no message carries yet, and steps
 * through them. It sends nothing: each answer goes with a message the user sends in its thread.
 */
export function UnsentAnswersFooter({
  rows,
  openKey,
  onScreenKey,
  onShow,
  onOpenThread,
}: {
  readonly rows: ReadonlyArray<WaitingToolRow>;
  readonly openKey: string | null;
  readonly onScreenKey: string | null;
  readonly onShow: (row: WaitingToolRow) => void;
  readonly onOpenThread: (thread: ScopedThreadRef) => void;
}) {
  const unsent = rows.filter((row) => row.drafted);
  const count = unsent.length;
  const showNext = () => {
    const next = rowsAfter(rows, openKey).find((row) => row.drafted);
    if (next === undefined) return;
    onShow(next);
    // Its answer is already in that thread's message box, so Send is there and not on the card.
    if (next.threadKey !== onScreenKey && composerHoldsQuestionResponse(next.thread, next.itemKey))
      onOpenThread(next.thread);
  };
  return (
    <footer className="flex shrink-0 items-center border-t border-border p-3 pe-9">
      <Tooltip>
        <TooltipTrigger render={<span className="ms-auto inline-flex" />}>
          <Button
            size="sm"
            variant={count > 0 ? "default" : "contrast-outline"}
            disabled={count === 0}
            aria-label={
              count === 0
                ? "All answers sent"
                : `${count} ${count === 1 ? "answer" : "answers"} not sent. Show the next one`
            }
            onClick={showNext}
          >
            {count === 0 ? (
              "All sent"
            ) : (
              <>
                {count} not sent
                <ArrowDownIcon aria-hidden />
              </>
            )}
          </Button>
        </TooltipTrigger>
        <TooltipPopup side="top" className="max-w-72">
          {count === 0
            ? "Every answer you picked or wrote in these threads has gone out."
            : `${count === 1 ? "One answer is" : `${count} answers are`} drafted but not sent. Shows the next one; nothing is sent until you send it.`}
        </TooltipPopup>
      </Tooltip>
    </footer>
  );
}
