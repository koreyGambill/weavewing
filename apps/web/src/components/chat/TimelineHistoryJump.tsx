import type { ThreadHistoryJump } from "@weave/client-runtime/state/threads";
import { useEffect, useEffectEvent, useRef, type RefObject } from "react";

import { useDelayedStatus } from "~/hooks/useDelayedStatus";
import { isCommandPaletteOpen } from "../../commandPaletteBus";
import { isInTileInUse, messageBoxPaneKey, relatedPaneKeyOf } from "../../lib/sideChatPane";
import { isTerminalFocused } from "../../lib/terminalFocus";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  eventPathContainsSelector,
  TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR,
} from "./composerFocusRedirect";
import type { TimelineViewport } from "./timelineViewport";

// Most jumps are over by then, and a notice that comes and goes at once only flickers.
const SHOW_DELAY_MS = 300;

/**
 * Says where a jump into older history goes while it loads. The reader ends it with Stop, with
 * Escape, or by moving the chat themselves.
 */
export function TimelineHistoryJump(props: {
  readonly jump: ThreadHistoryJump;
  readonly viewportRef: RefObject<TimelineViewport | null>;
  /** Space the find bar takes above. */
  readonly top: number;
  /** The chat opens with this jump, so nothing else says why it does not stand where it was. */
  readonly showAtOnce: boolean;
  readonly onStop: () => void;
}) {
  const { jump, viewportRef } = props;
  const { throughEntryId, turnsAway, turnsLeft } = jump;
  const rootRef = useRef<HTMLDivElement>(null);
  const stop = useEffectEvent(props.onStop);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- listens for the reader's own movement in the chat and for Escape while the jump loads
  useEffect(() => {
    const unsubscribe = viewportRef.current?.subscribe((navigation) => {
      // The notice is gone and the chat goes to the loaded row by itself.
      if (rootRef.current === null) return;
      // A click into the text, such as to select some, moves nothing.
      if (navigation.source !== "pointer" || navigation.onScrollbar) stop();
    });
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || event.keyCode === 229) return;
      if (
        // Several tiles can each go somewhere at once.
        !isInTileInUse(rootRef.current, event.target) ||
        messageBoxPaneKey(event.target) !== relatedPaneKeyOf(rootRef.current) ||
        isCommandPaletteOpen() ||
        isTerminalFocused() ||
        eventPathContainsSelector(event, TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR)
      )
        return;
      // Ahead of everything else Escape does here, such as closing find.
      event.preventDefault();
      event.stopPropagation();
      stop();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      unsubscribe?.();
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [viewportRef]);
  const delayed = useDelayedStatus(throughEntryId, true, SHOW_DELAY_MS) === true;
  const shown = props.showAtOnce || delayed;
  const percent =
    turnsAway === null || turnsLeft === null || turnsAway === 0
      ? null
      : Math.round((1 - turnsLeft / turnsAway) * 100);
  return (
    <div
      ref={rootRef}
      data-timeline-history-jump
      className="pointer-events-none absolute inset-x-0 z-30 flex justify-center px-3"
      style={{ top: props.top }}
    >
      {shown ? (
        <div className="pointer-events-auto flex items-center gap-2 rounded-lg border bg-popover py-1 ps-3 pe-1 text-xs text-muted-foreground shadow-sm">
          <span role="status">
            {turnsAway === null || turnsAway < 2
              ? "Going to an earlier message…"
              : `Going ${turnsAway.toLocaleString()} turns back…`}
          </span>
          {percent === null ? null : (
            <span aria-hidden className="tabular-nums">
              {percent}%
            </span>
          )}
          <Tooltip>
            <TooltipTrigger render={<Button size="xs" variant="ghost" onClick={props.onStop} />}>
              Stop
            </TooltipTrigger>
            <TooltipPopup>Stay where you are (Esc)</TooltipPopup>
          </Tooltip>
        </div>
      ) : null}
    </div>
  );
}
