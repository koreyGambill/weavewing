import { useEffect, useEffectEvent, useRef, useState, type KeyboardEvent } from "react";
import {
  ArrowDownIcon,
  ArrowDownToLineIcon,
  ArrowUpIcon,
  ArrowUpToLineIcon,
  XIcon,
} from "lucide-react";
import { Button } from "../ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { useDelayedStatus } from "~/hooks/useDelayedStatus";
import { cn, isMacPlatform } from "~/lib/utils";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { THREAD_DETAILS_CARD_GAP } from "./threadDetailsCardLayout";

interface ThreadFindBarProps {
  readonly open: boolean;
  readonly query: string;
  /** The matches above and below what is on screen, and those here; null while counting. */
  readonly counts: {
    readonly above: number;
    readonly below: number;
    readonly here: number;
    readonly total: number;
  } | null;
  /** The end the reader stepped against, and how often. */
  readonly end?: { readonly side: "first" | "last"; readonly pushes: number } | null;
  /** Steps start over at the other end, as in a file. */
  readonly startsOver?: boolean;
  readonly openFailed?: boolean;
  readonly status: "loading" | "error" | null;
  /** The reader has pressed an arrow, and it has to wait for the search. */
  readonly stepWaits?: boolean;
  readonly onRetry: () => void;
  readonly focusRequestId: number;
  /** Whether taking the keyboard selects the query, so that typing replaces it. */
  readonly focusSelects?: boolean;
  readonly onQueryChange: (query: string) => void;
  readonly onUp: () => void;
  readonly onDown: () => void;
  /** Goes to the first or last match of all; left out where steps start over. */
  readonly onJump?: (side: "first" | "last") => void;
  readonly onClose: () => void;
  readonly label?: string;
  /** Says what is not searched when nothing matches. */
  readonly emptyHint?: string;
}

const COUNTING_DELAY_MS = 400;
export const THREAD_FIND_BAR_RESERVED_HEIGHT = 36 + THREAD_DETAILS_CARD_GAP;

export function ThreadFindBar(props: ThreadFindBarProps) {
  const {
    label: name = "Find in thread",
    emptyHint = "Searches messages and visible steps, not tool output",
  } = props;
  const inputRef = useRef<HTMLInputElement | null>(null);

  const takeKeyboard = useEffectEvent(() => {
    const input = inputRef.current;
    input?.focus();
    if (props.focusSelects === false)
      input?.setSelectionRange(input.value.length, input.value.length);
    else input?.select();
  });
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- focuses and selects the input DOM node when the bar opens or a find shortcut fires
  useEffect(() => {
    if (props.open) takeKeyboard();
  }, [
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Each find shortcut bumps the request id, so an already-open bar refocuses and reselects its query.
    props.focusRequestId,
    props.open,
  ]);

  // Short counts come without a word about it, or the label would flicker with every letter. Whoever
  // waits for an arrow sees at once why, and the label then stays until the counts are there.
  const isCounting = props.open && props.status === "loading";
  const countsLong =
    useDelayedStatus("thread-find", isCounting ? true : null, COUNTING_DELAY_MS) === true;
  const [explained, setExplained] = useState<string | null>(null);
  if (isCounting && props.stepWaits && explained !== props.query) setExplained(props.query);
  if (!isCounting && explained !== null) setExplained(null);
  const counting = countsLong || explained === props.query ? "Counting…" : "";
  const end = props.end ?? null;
  const barRef = useRef<HTMLDivElement | null>(null);
  const nudge = useEffectEvent(() => {
    if (end === null || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    barRef.current?.animate(
      { translate: ["0 0", end.side === "last" ? "0 6px" : "0 -6px", "0 0"] },
      { duration: 180, easing: "ease-out" },
    );
  });
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- plays one short animation in the browser for each step against an end
  useEffect(() => {
    if (end !== null) nudge();
  }, [end]);

  if (!props.open) return null;

  const hasQuery = props.query.trim().length > 0;
  const { counts } = props;
  const total = counts?.total ?? 0;
  const noResults = hasQuery && !props.status && counts !== null && total === 0;
  const label = !hasQuery
    ? ""
    : props.status === "error"
      ? "Search failed"
      : props.status === "loading"
        ? counting
        : noResults
          ? "No matches"
          : counts !== null && counts.here > 0
            ? `${counts.here} here`
            : "";
  const note = props.openFailed ? "Couldn't open this result" : noResults ? emptyHint : null;
  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    const side = props.onJump && jumpKey(event);
    if (side) {
      event.preventDefault();
      event.stopPropagation();
      props.onJump(side);
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      props.onClose();
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      // Holding the key stops at an end, with one nudge for all of it.
      if (event.repeat && end !== null) return;
      if (event.shiftKey) props.onUp();
      else props.onDown();
    }
  };

  return (
    <div
      ref={barRef}
      data-thread-find-bar
      className="absolute top-3 right-3 z-40 w-[min(22rem,calc(100%-1.5rem))] transition-opacity duration-150 ease-out starting:opacity-0 motion-reduce:transition-none"
    >
      <InputGroup
        variant="popover"
        size="lg"
        onContextMenu={(event) => event.stopPropagation()}
        role="search"
        aria-label={name}
        aria-busy={props.status === "loading"}
        className="w-full"
      >
        <InputGroupInput
          ref={inputRef}
          type="search"
          size="sm"
          value={props.query}
          aria-label={name}
          placeholder={name}
          maxLength={200}
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => props.onQueryChange(event.target.value)}
          onKeyDown={handleKeyDown}
        />
        <InputGroupAddon align="inline-end" inset="pill">
          <span
            aria-live="polite"
            className={cn(
              "text-xs tabular-nums whitespace-nowrap",
              noResults ? "text-destructive" : "text-muted-foreground",
            )}
          >
            {label}
          </span>
          {props.status === "error" ? (
            <Button size="xs" variant="ghost" onClick={props.onRetry}>
              Retry
            </Button>
          ) : null}
          {hasQuery && (counts === null ? props.status === "loading" : total > 0) ? (
            <>
              {end?.side === "first" && props.onJump ? (
                <JumpButton side="last" onClick={() => props.onJump?.("last")} />
              ) : (
                <FindArrow
                  side="above"
                  count={counts && counts.above}
                  here={counts?.here ?? 0}
                  startsOver={props.startsOver === true}
                  stands={end?.side === "last"}
                  onClick={props.onUp}
                />
              )}
              {end?.side === "last" && props.onJump ? (
                <JumpButton side="first" onClick={() => props.onJump?.("first")} />
              ) : (
                <FindArrow
                  side="below"
                  count={counts && counts.below}
                  here={counts?.here ?? 0}
                  startsOver={props.startsOver === true}
                  stands={end?.side === "first"}
                  onClick={props.onDown}
                />
              )}
            </>
          ) : null}
          <Button size="icon-xs" variant="ghost" aria-label="Close find" onClick={props.onClose}>
            <XIcon />
          </Button>
        </InputGroupAddon>
      </InputGroup>
      {note !== null ? (
        <Note>{note}</Note>
      ) : end !== null && (counts === null || total > 0) ? (
        <PassingNote key={`${end.side}:${end.pushes}`}>
          {end.side === "last" ? "Last match" : "First match"}
        </PassingNote>
      ) : null}
    </div>
  );
}

function Note(props: { readonly children: string }) {
  return (
    <p
      role="status"
      className="mt-1 ml-auto w-fit max-w-full rounded-lg border bg-popover px-3 py-1.5 text-xs text-muted-foreground shadow-sm"
    >
      {props.children}
    </p>
  );
}

/** A note that leaves by itself, so it does not cover the text the reader stays at. */
function PassingNote(props: { readonly children: string }) {
  const [shown, setShown] = useState(true);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- a browser timer takes the note away
  useEffect(() => {
    const timer = setTimeout(() => setShown(false), 2000);
    return () => clearTimeout(timer);
  }, []);
  return shown ? <Note>{props.children}</Note> : null;
}

/** One way to go: its arrow, how many matches lie there, and its key. */
function FindArrow(props: {
  readonly side: "above" | "below";
  /** Null while counting: the arrow already works, and the step waits for the answer. */
  readonly count: number | null;
  readonly here: number;
  readonly startsOver: boolean;
  /** Stands out while the reader is at the other end. */
  readonly stands: boolean;
  readonly onClick: () => void;
}) {
  const up = props.side === "above";
  const key = up ? "Shift+Enter" : "Enter";
  const Arrow = up ? ArrowUpIcon : ArrowDownIcon;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            size="xs"
            variant="ghost"
            aria-label={`Go to the match ${props.side}${props.count === null ? "" : `, ${props.count} ${props.side}`}`}
            disabled={props.count !== null && props.count + props.here === 0 && !props.startsOver}
            onClick={props.onClick}
          />
        }
      >
        <span
          className={cn(
            "flex items-center gap-1 tabular-nums",
            props.stands && props.count !== 0 && "text-primary",
          )}
        >
          <Arrow aria-hidden />
          {props.count === null ? null : `${props.count} ${props.side}`}
        </span>
      </TooltipTrigger>
      <TooltipPopup>{`${up ? "Match above" : "Match below"} (${key})`}</TooltipPopup>
    </Tooltip>
  );
}

/** Ctrl+Home and Ctrl+End, or Command with the arrows on a Mac, name an end of the whole search. */
function jumpKey(event: KeyboardEvent): "first" | "last" | null {
  if (event.shiftKey || event.altKey) return null;
  const mac = isMacPlatform(navigator.platform);
  if (mac ? !event.metaKey || event.ctrlKey : !event.ctrlKey || event.metaKey) return null;
  if (event.key === (mac ? "ArrowUp" : "Home")) return "first";
  return event.key === (mac ? "ArrowDown" : "End") ? "last" : null;
}

/** Shown at one end only: goes to the match at the other end of the thread. */
function JumpButton(props: { readonly side: "first" | "last"; readonly onClick: () => void }) {
  const first = props.side === "first";
  const mac = isMacPlatform(navigator.platform);
  const key = mac ? (first ? "⌘↑" : "⌘↓") : first ? "Ctrl+Home" : "Ctrl+End";
  const Arrow = first ? ArrowUpToLineIcon : ArrowDownToLineIcon;
  return (
    <Tooltip>
      <TooltipTrigger render={<Button size="xs" variant="ghost" onClick={props.onClick} />}>
        <Arrow aria-hidden />
        {first ? "First match" : "Last match"}
      </TooltipTrigger>
      <TooltipPopup>{`Go to the ${props.side} match of the thread (${key})`}</TooltipPopup>
    </Tooltip>
  );
}
