import { scopedThreadKey, scopeThreadRef } from "@weave/client-runtime/environment";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/models";
import type { EnvironmentId } from "@weave/contracts";
import { arcKey } from "@weave/client-runtime/state/thread-standings";
import { threadAsks, withThreadActivity } from "@weave/client-runtime/thread-activity";
import { isLastKnown } from "@weave/client-runtime/goals";
import { LAST_KNOWN, threadWorkStatus, WORK_STATUS } from "@weave/client-runtime/work-status";
import { ArrowDownIcon, ArrowUpIcon, ChevronDownIcon, EllipsisIcon } from "lucide-react";
import {
  type DragEvent,
  memo,
  type KeyboardEvent as ReactKeyboardEvent,
  type KeyboardEvent,
  type MouseEvent,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from "react";

import { observeIntersection } from "~/lib/observeIntersection";
import { observeResize } from "~/lib/observeResize";
import { sameProps } from "~/lib/sameProps";
import { useThreadSelectionStore } from "../../threadSelectionStore";
import { cn } from "~/lib/utils";
import { useUiStateStore } from "../../uiStateStore";
import { useClientSettings } from "../../hooks/useSettings";
import {
  hasUnseenCompletion,
  resolveSidebarRowStatus,
  resolveThreadLastVisitedAt,
} from "../Sidebar.logic";
import { ThreadGlyph } from "../ThreadGlyph";
import { WorkStatusMark, workStatusTextClass } from "../WorkStatusMark";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  arcNeedsText,
  folderMarkNeeded,
  mostUrgentNeed,
  sidebarArcsOf,
  sidebarArcDetails,
  sidebarArcSummary,
  type SidebarArc,
  type SidebarArcArea,
  type SidebarArcSummaryPart,
  type SidebarNeed,
  orderArcSymbols,
  sidebarEntryThreads,
  SYMBOLS_SHOWN_FOLDER,
  SYMBOLS_SHOWN_NARROW,
  type SidebarArcSymbol,
  sidebarThreadNeed,
} from "./sidebarArcs.logic";
import { ArcReviewMark } from "../initiative/ReviewMark";
import { useLiveShellEnvironments } from "../initiative/state";
import { useArcAttention, useAttentionAmong, useStandingsAmong } from "../../state/threadStandings";
import type { SidebarFields } from "./sidebarFields";
import { SidebarArcMark, SidebarFolderMark } from "./SidebarHeadingMarks";
import { MAX_SIDEBAR_THREAD_GROUP_NAME_LENGTH } from "./sidebarThreadGroups.logic";
import {
  activeThreadBorder,
  SIDEBAR_ARC_LINE,
  SIDEBAR_NEED_CLASS_NAME,
  type SidebarFolderDepth,
  sidebarFolderEdge,
} from "./sidebarRowStyles";

type Thread = EnvironmentThreadShell;

const threadKeyOf = (thread: Thread) =>
  scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));

const SUMMARY_CLASS_NAME: Record<SidebarArcSummaryPart["tone"], string> = {
  need: `font-medium ${workStatusTextClass("needs you")}`,
  blocked: `font-medium ${workStatusTextClass("blocked")}`,
  working: workStatusTextClass("working"),
  finished: workStatusTextClass("done"),
  quiet: "text-sidebar-muted-foreground",
};

/** What a thread needs, in one line. */
export function SidebarNeedLine({
  need,
  onOpen,
  className,
}: {
  need: SidebarNeed;
  /** Goes to what the line asks, without pressing the row around it. */
  onOpen?: (() => void) | undefined;
  className?: string | undefined;
}) {
  const Line = onOpen ? "button" : "span";
  return (
    <Line
      {...(onOpen
        ? {
            type: "button" as const,
            onClick: (event: MouseEvent) => {
              event.stopPropagation();
              onOpen();
            },
            onKeyDown: (event: KeyboardEvent) => event.stopPropagation(),
          }
        : {})}
      className={cn(
        "flex min-w-0 items-baseline gap-1.5 text-xs leading-4",
        onOpen &&
          "relative z-10 max-w-full cursor-pointer rounded-sm text-start outline-none hover:underline focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        SIDEBAR_NEED_CLASS_NAME[need.tone],
        className,
      )}
    >
      <span className="min-w-0 truncate">{need.text}</span>
      {need.more > 0 ? <span className="shrink-0 tabular-nums">+{need.more}</span> : null}
    </Line>
  );
}

/**
 * Marks a closed folder whose symbols leave a status out, which a narrow list does sooner. Its words
 * can wrap out of sight.
 */
function FolderMark({
  status,
  count,
  text,
  symbols,
  lastKnown = false,
}: {
  status: "needs you" | "blocked";
  count: number;
  text: string;
  lastKnown?: boolean | undefined;
  symbols: ReadonlyArray<SidebarArcSymbol<Thread>>;
}) {
  const needed = count === 0 ? null : folderMarkNeeded(symbols, status);
  if (needed === null) return null;
  return (
    <span
      className={cn(
        "ms-1.5 h-5 shrink-0 items-center",
        needed === "narrow" ? "hidden @max-[13rem]/thread-list:flex" : "flex",
      )}
    >
      <WorkStatusMark status={status} text={text} size="xs" lastKnown={lastKnown} />
    </span>
  );
}

export function useThreadStates(threads: readonly Thread[], waitingCards: ReadonlySet<string>) {
  const visitedLocally = useUiStateStore((state) => state.threadLastVisitedAtById);
  const { activities, goals } = useStandingsAmong(threads.map(threadKeyOf));
  const arcsOn = useClientSettings((settings) => settings.initiativesEnabled);
  const liveEnvironments = useLiveShellEnvironments();
  return threads.map((thread) => {
    const key = threadKeyOf(thread);
    const seen = {
      ...thread,
      lastVisitedAt: resolveThreadLastVisitedAt(thread.lastVisitedAt, visitedLocally[key]),
    };
    const activity = activities.get(key);
    const status = withThreadActivity(resolveSidebarRowStatus(seen), activity);
    const running = status === "working" || status === "preparing";
    const need = sidebarThreadNeed(seen, status, waitingCards.has(thread.environmentId));
    const live = liveEnvironments.has(thread.environmentId);
    const worksOn = (arcsOn ? goals.get(key) : undefined) ?? [];
    const state = threadWorkStatus({
      needsYou: need !== null,
      activity: running ? "working" : activity,
      finished: status === "ready" && hasUnseenCompletion(seen),
      goals: worksOn,
      live,
    });
    const halts = worksOn.filter((goal) => goal.status === state);
    return {
      of: thread,
      need: live ? need : null,
      lastKnown: halts.length > 0 && halts.every(isLastKnown),
      state,
      running,
    };
  });
}

/** What the user has to do among these threads, read the way their rows read it. */
export function useNeeds(threads: readonly Thread[], waitingCards: ReadonlySet<string>) {
  const states = useThreadStates(threads, waitingCards);
  const needs = states.flatMap(({ of, need }) => (need === null ? [] : [{ of, need }]));
  return {
    symbols: states.map(({ of, state, running, lastKnown }) => ({
      thread: of,
      state,
      running,
      lastKnown,
    })),
    needs,
    urgent: mostUrgentNeed(needs),
    needKeys: needs.map(({ of }) => threadKeyOf(of)),
    needsYou: needs.length,
    working: states.filter(({ state }) => state === "working").length,
    finished: states.filter(({ state }) => state === "new reply").length,
  };
}

function SymbolGlyph({ symbol, quiet }: { symbol: SidebarArcSymbol<Thread>; quiet: boolean }) {
  const { thread, state, running } = symbol;
  const mark = quiet && state !== "new reply" ? null : state;
  return (
    <span className="flex h-5 shrink-0 items-center gap-0.75 px-0.5">
      <ThreadGlyph
        threadId={thread.id}
        seed={thread.glyphSeed}
        working={running}
        decorative
        tight
        className={cn("size-3.5", state === null && "opacity-60")}
      />
      {mark === null ? null : (
        <WorkStatusMark status={mark} size="xs" decorative lastKnown={symbol.lastKnown} />
      )}
    </span>
  );
}

/** The most an arc's line draws; how many fit is up to its width. */
const SYMBOLS_SHOWN_ARC = 8;

function SymbolButton({
  symbol,
  onOpenThread,
  inHeading = false,
  className,
  place,
  row,
}: {
  symbol: SidebarArcSymbol<Thread>;
  onOpenThread: (thread: Thread) => void;
  /** On an arc's line, whose own marks say what needs attention, and where some may not fit. */
  inHeading?: boolean | undefined;
  className?: string | undefined;
  /** Where the thread's full row is. */
  place?: string | undefined;
  /** Makes it a row of its own for the arrow keys. */
  row?: { readonly id: string; readonly parent: string } | undefined;
}) {
  const { thread, state, lastKnown } = symbol;
  const word = state === "open" ? "State unknown" : state && WORK_STATUS[state].word;
  const label = lastKnown ? `${word}, last known` : word;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            // One that does not fit is out of sight, so the arc's rows are how the keyboard gets there.
            tabIndex={inHeading ? -1 : undefined}
            data-sidebar-row={row?.id}
            data-sidebar-parent={row?.parent}
            aria-label={[`Open ${thread.title}`, label?.toLowerCase(), place && `shown in ${place}`]
              .filter(Boolean)
              .join(", ")}
            onClick={() => onOpenThread(thread)}
            className={cn(
              "pointer-events-auto relative flex h-5 min-w-5 cursor-pointer items-center justify-center rounded outline-none hover:bg-sidebar-row-active focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              className,
            )}
          />
        }
      >
        <SymbolGlyph symbol={symbol} quiet={inHeading} />
      </TooltipTrigger>
      <TooltipPopup side="top">
        {thread.title}
        {label ? <span className="text-muted-foreground"> · {label}</span> : null}
      </TooltipPopup>
    </Tooltip>
  );
}

/** A symbol on an arc's line, which nothing reads out while it is wrapped out of sight. */
function ArcSymbol(props: {
  symbol: SidebarArcSymbol<Thread>;
  onOpenThread: (thread: Thread) => void;
}) {
  const [cut, setCut] = useState(false);
  return (
    <span
      ref={(node) =>
        node === null
          ? undefined
          : observeIntersection(node, (entry) => setCut(entry.intersectionRatio < 0.5), {
              root: node.parentElement,
              threshold: 0.5,
            })
      }
      className={cn("flex h-5 shrink-0", cut && "invisible")}
    >
      <SymbolButton {...props} inHeading />
    </span>
  );
}

/** The threads of a closed folder: who is in it, and who is busy. */
function FolderSymbols({
  symbols,
  shown,
  onOpenThread,
}: {
  symbols: ReadonlyArray<SidebarArcSymbol<Thread>>;
  shown: number;
  onOpenThread: (thread: Thread) => void;
}) {
  const narrow = Math.min(shown, SYMBOLS_SHOWN_NARROW);
  const more = (count: number, className: string) =>
    symbols.length > count ? (
      <span className={cn("ps-0.5 text-xs tabular-nums text-sidebar-muted-foreground", className)}>
        +{symbols.length - count}
      </span>
    ) : null;
  return (
    <span className="pointer-events-none relative z-10 -ms-0.5 flex h-5 shrink-0 items-center gap-1">
      {symbols.slice(0, shown).map((symbol, index) => (
        <SymbolButton
          key={`${symbol.thread.environmentId}:${symbol.thread.id}`}
          symbol={symbol}
          onOpenThread={onOpenThread}
          className={index >= narrow ? "@max-[13rem]/thread-list:hidden" : undefined}
        />
      ))}
      {more(shown, narrow < shown ? "@max-[13rem]/thread-list:hidden" : "")}
      {narrow < shown ? more(narrow, "hidden @max-[13rem]/thread-list:inline") : null}
    </span>
  );
}

/** Lets a heading be picked up. The list decides where it lands. */
export interface SidebarHeadingDrag {
  readonly onDragStart: (id: string, event: DragEvent) => void;
  readonly onDragEnd: () => void;
}

const dragProps = (id: string, drag: SidebarHeadingDrag | null) =>
  drag === null
    ? {}
    : {
        draggable: true,
        onDragStart: (event: DragEvent) => drag.onDragStart(id, event),
        onDragEnd: drag.onDragEnd,
      };

// The list rebuilds its arcs whenever any thread changes, so headings compare what is in them.
interface HeadingProps {
  collapsed: boolean;
  waitingCards: ReadonlySet<string>;
  openThreadOutline?: "green" | "yellow" | undefined;
  revealOpenThread?: ((row: HTMLElement) => (() => void) | undefined) | undefined;
  onToggle: (id: string) => void;
  drag: SidebarHeadingDrag | null;
  /** Names the drop area below the heading while threads can be ordered by hand. */
  dropGroup?: string | undefined;
}

/** A mark with how many there are of it. The number goes before the arc's name loses a letter. */
function ArcCount({
  status,
  count,
  atLeast = false,
  text,
  lastKnown = false,
  onClick,
}: {
  status: "needs you" | "blocked";
  count: number;
  /** There may be more, which cannot be read. */
  atLeast?: boolean | undefined;
  text: string;
  lastKnown?: boolean | undefined;
  onClick: () => void;
}) {
  if (count === 0) return null;
  return (
    <>
      <span className="relative z-10 flex shrink-0" onClick={onClick}>
        <WorkStatusMark status={status} text={text} lastKnown={lastKnown} />
      </span>
      {count > 1 || atLeast ? (
        <span
          aria-hidden
          data-arc-count={status}
          className={cn(
            // The first item of a line never wraps, so an empty one lets the number wrap out of sight.
            "-ms-1 flex h-5 min-w-0 shrink-[9999] flex-wrap overflow-hidden text-xs leading-5 font-medium tabular-nums",
            lastKnown ? "text-sidebar-muted-foreground" : workStatusTextClass(status),
          )}
        >
          <span className="h-5 w-0" />
          <span>
            {count}
            {atLeast && "+"}
          </span>
        </span>
      ) : null}
    </>
  );
}

const blockedText = (count: number, lastKnown: boolean) =>
  `${count} blocked${lastKnown ? ", last known" : ""}`;

/** An arc's name as every list of arcs writes it: on one line, in the color of its line. */
export function ArcName({
  lastKnown = false,
  children,
}: {
  lastKnown?: boolean | undefined;
  children: string;
}) {
  return (
    <span
      className={cn(
        "min-w-0 truncate text-sm leading-6 font-semibold tracking-tight",
        lastKnown ? "text-sidebar-muted-foreground" : "text-sidebar-arc-name",
      )}
    >
      {children}
    </span>
  );
}

/** What ends an arc's line in every list of arcs: what asks for attention, then its goals' ring. */
export function ArcMarks({
  needsYou,
  atLeast,
  needsYouText,
  blocked,
  stopped,
  goals,
  status,
  lastKnown = false,
  onClick,
}: {
  needsYou: number;
  atLeast?: boolean | undefined;
  needsYouText: string;
  blocked: number;
  /** What a stop by the user says, while the arc stands at it. */
  stopped: string | undefined;
  goals: { readonly done: number; readonly total: number };
  /** How the arc is going, in words. */
  status: readonly string[];
  /** Its computer does not answer, so this is how it last stood. */
  lastKnown?: boolean | undefined;
  /** The marks sit above the heading's own click target, so they pass clicks on. */
  onClick: () => void;
}) {
  return (
    <>
      <ArcCount
        status="needs you"
        count={needsYou}
        atLeast={atLeast}
        text={needsYouText}
        onClick={onClick}
      />
      <ArcCount
        status="blocked"
        count={blocked}
        text={blockedText(blocked, lastKnown)}
        lastKnown={lastKnown}
        onClick={onClick}
      />
      {stopped !== undefined && (
        <span className="relative z-10 flex shrink-0" onClick={onClick}>
          <WorkStatusMark status="paused" text={stopped} />
        </span>
      )}
      <SidebarArcMark
        goals={goals}
        status={lastKnown ? [...status, LAST_KNOWN] : status}
        lastKnown={lastKnown}
        onClick={onClick}
      />
    </>
  );
}

/**
 * An arc on one line, as slim as a folder: its name in the color of its line, and at the end what
 * asks for attention and the ring of its goals. The line opens the arc, and the arrow before the name
 * folds it. No other symbol stands there, so one is always a thread. Closed, its threads' symbols take
 * whatever room the name leaves.
 */
export const SidebarArcHeading = memo(function SidebarArcHeading(
  props: HeadingProps & {
    arc: SidebarArc<Thread>;
    /** The tree row of the open folder it is in. */
    parentRow: string | undefined;
    depth: SidebarFolderDepth;
    fields: SidebarFields;
    onOpen: (arc: SidebarArc<Thread>) => void;
    onOpenThread: (thread: Thread) => void;
    onContextMenu: (arc: SidebarArc<Thread>, position: { x: number; y: number }) => void;
  },
) {
  const { arc, collapsed, fields, onOpenThread } = props;
  const { group } = arc;
  // An arc speaks for all its threads, wherever their full rows are.
  const facts = useNeeds([...arc.threads, ...arc.elsewhere], props.waitingCards);
  const own = useNeeds(arc.threads, props.waitingCards);
  const asks = useArcAttention(group.homeProject.environmentId, group.id);
  const [needsYou, blocked] = [asks.needsYou.length, asks.blocked.length];
  const summary = sidebarArcSummary({
    ...facts,
    needsYou,
    blocked,
    goals: arc.goals,
    paused: group.status === "paused",
    stopped: asks.stop?.text ?? null,
  }).map(({ text }) => text);
  const lastKnown = isLastKnown(group);
  const details = sidebarArcDetails({
    needs: facts.needs.map(({ of, need }) => ({ title: of.title, need })),
    goals: arc.goals.open,
  });
  if (lastKnown) details.push(LAST_KNOWN);
  const holdsOpenThread = props.openThreadOutline !== undefined;
  const symbols = collapsed && fields.symbols ? orderArcSymbols(facts.symbols) : [];
  const open = () => props.onOpen(arc);
  const rowId = `group:${arc.id}`;
  return (
    <li
      data-testid="sidebar-arc-heading"
      data-sidebar-group-header={props.dropGroup}
      data-sidebar-needs={collapsed && own.needsYou > 0 ? JSON.stringify(own.needKeys) : undefined}
      className={cn(
        "relative mt-3 list-none first:mt-0",
        sidebarFolderEdge(props.depth, "before:-top-4.5"),
        // Open, its line starts at the arc itself, as a folder's edge does.
        !collapsed && cn(SIDEBAR_ARC_LINE, "after:top-0.5 after:rounded-t-sm"),
      )}
      {...dragProps(arc.id, props.drag)}
    >
      <div
        className={cn(
          "relative flex h-6 items-center gap-1.5 rounded-md ps-5 pe-2 hover:bg-sidebar-row-hover pointer-coarse:ps-8",
          holdsOpenThread && "bg-sidebar-row-active",
          activeThreadBorder(props.openThreadOutline),
        )}
        onContextMenu={(event: MouseEvent) => {
          event.preventDefault();
          props.onContextMenu(arc, { x: event.clientX, y: event.clientY });
        }}
      >
        <button
          type="button"
          data-sidebar-action-for={rowId}
          aria-expanded={!collapsed}
          aria-label={`Threads of ${group.name}`}
          onClick={() => props.onToggle(arc.id)}
          // A finger gets the empty space around the line too.
          className="absolute -start-1 top-0 z-10 flex size-6 cursor-pointer items-center justify-center rounded-md ps-1.5 text-sidebar-muted-foreground outline-none hover:bg-sidebar-row-active hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring pointer-coarse:w-9 pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-top-2 pointer-coarse:after:-bottom-1"
        >
          <ChevronDownIcon
            aria-hidden
            className={cn("size-3 transition-transform", collapsed && "-rotate-90")}
          />
        </button>
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                ref={(row) => (row === null ? undefined : props.revealOpenThread?.(row))}
                data-sidebar-row={rowId}
                data-sidebar-parent={props.parentRow}
                aria-current={holdsOpenThread || undefined}
                aria-description={["Arc", ...summary, ...details].join(". ")}
                onClick={open}
                // The whole heading is the target; its arrow, symbols and marks sit above it.
                className="flex min-w-0 scroll-my-12 cursor-pointer text-start outline-none after:absolute after:inset-0 after:rounded-md focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring"
              />
            }
          >
            <ArcName lastKnown={lastKnown}>{group.name}</ArcName>
          </TooltipTrigger>
          <TooltipPopup side="right" align="start" className="max-w-80">
            <p className="font-medium">{group.name}</p>
            {summary.length > 0 ? <p>{summary.join(" · ")}</p> : null}
            {details.map((line) => (
              <p key={line} className="wrap-anywhere">
                {line}
              </p>
            ))}
            <p className="text-muted-foreground">
              Arc: an outcome, and the threads working towards it.
            </p>
          </TooltipPopup>
        </Tooltip>
        {/* Only what the name leaves free. A symbol that does not fit wraps out of sight whole. */}
        <span
          data-arc-symbols
          className={cn(
            "pointer-events-none relative z-10 flex h-5 min-w-0 flex-1 basis-0 flex-wrap justify-end gap-x-1 overflow-hidden",
            symbols.length === 0 && "-ms-1.5",
          )}
        >
          <span className="h-5 w-0" />
          {symbols.slice(0, SYMBOLS_SHOWN_ARC).map((symbol) => (
            <ArcSymbol
              key={`${symbol.thread.environmentId}:${symbol.thread.id}`}
              symbol={symbol}
              onOpenThread={onOpenThread}
            />
          ))}
        </span>
        {/* An offer waits for nobody, so it stays out of what the heading asks for. */}
        {!lastKnown && (
          <span className="relative z-10 flex shrink-0">
            <ArcReviewMark environmentId={group.homeProject.environmentId} arcId={group.id} />
          </span>
        )}
        <ArcMarks
          needsYou={needsYou}
          needsYouText={arcNeedsText(needsYou)}
          blocked={blocked}
          stopped={asks.stop?.text}
          goals={arc.goals}
          status={summary}
          lastKnown={lastKnown}
          onClick={open}
        />
      </div>
    </li>
  );
}, sameProps);

export interface SidebarArcLinkGroup {
  /** The arc the rows are in, as two can share a name, or the section. */
  readonly id: string;
  /** Where the full rows are: another arc's name, or a section. */
  readonly place: string;
  readonly threads: readonly Thread[];
  readonly onGoToPlace: (() => void) | undefined;
}

/** An arc's threads whose full rows are elsewhere: their symbols, and where those rows are. */
export const SidebarArcLinks = memo(function SidebarArcLinks({
  groups,
  depth,
  parentRow,
  waitingCards,
  onOpenThread,
}: {
  depth: SidebarFolderDepth;
  groups: readonly SidebarArcLinkGroup[];
  parentRow: string;
  waitingCards: ReadonlySet<string>;
  onOpenThread: (thread: Thread) => void;
}) {
  const { symbols } = useNeeds(
    groups.flatMap(({ threads }) => threads),
    waitingCards,
  );
  return (
    <li
      data-testid="sidebar-arc-links"
      className={cn(
        "relative flex min-h-7 list-none flex-wrap items-center gap-x-3 py-1 ps-3 pe-2",
        sidebarFolderEdge(depth),
        SIDEBAR_ARC_LINE,
        // Reaches past the empty item that ends the threads above.
        "after:-top-1.5",
      )}
    >
      {groups.map(({ id, place, threads, onGoToPlace }) => (
        <span key={id} className="flex max-w-full min-w-0 items-center gap-1.5">
          <span className="-ms-0.5 flex shrink-0 flex-wrap items-center gap-1">
            {orderArcSymbols(symbols.filter(({ thread }) => threads.includes(thread))).map(
              (symbol) => (
                <SymbolButton
                  key={`${symbol.thread.environmentId}:${symbol.thread.id}`}
                  symbol={symbol}
                  place={place}
                  row={{ id: JSON.stringify([parentRow, symbol.thread.id]), parent: parentRow }}
                  onOpenThread={onOpenThread}
                />
              ),
            )}
          </span>
          <button
            type="button"
            disabled={onGoToPlace === undefined}
            onClick={onGoToPlace}
            className="min-w-0 cursor-pointer truncate rounded-sm text-start text-2xs leading-4 text-sidebar-muted-foreground outline-none hover:text-sidebar-foreground hover:underline focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-default disabled:no-underline"
          >
            shown in {place}
          </button>
        </span>
      ))}
    </li>
  );
}, sameProps);

function FolderNameInput(props: {
  name: string;
  onCommit: (name: string) => void;
  onCancel: () => void;
}) {
  // Enter and Escape blur the input as it unmounts; that blur must not commit again.
  const settledRef = useRef(false);
  const handleKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    event.stopPropagation();
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter") {
      event.preventDefault();
      settledRef.current = true;
      props.onCommit(event.currentTarget.value);
    } else if (event.key === "Escape") {
      event.preventDefault();
      settledRef.current = true;
      props.onCancel();
    }
  };
  return (
    <input
      autoFocus
      defaultValue={props.name}
      aria-label="Folder name"
      maxLength={MAX_SIDEBAR_THREAD_GROUP_NAME_LENGTH}
      onFocus={(event) => event.currentTarget.select()}
      onKeyDown={handleKeyDown}
      onBlur={(event) => {
        if (!settledRef.current) props.onCommit(event.currentTarget.value);
      }}
      className="min-w-0 flex-1 rounded-sm bg-card px-1 text-xs font-medium text-card-foreground outline-none ring-1 ring-inset ring-input focus:ring-foreground"
    />
  );
}

/** A folder over its arcs and threads: a quiet label on a rule, so the level costs no indentation. */
export const SidebarAreaHeading = memo(function SidebarAreaHeading(
  props: HeadingProps & {
    area: SidebarArcArea<Thread>;
    /** How many folders it is in; 1 once the folder is itself in one. */
    depth: SidebarFolderDepth;
    /** The tree row of the folder it is in. */
    parentRow: string | undefined;
    fields: SidebarFields;
    onOpenThread: (thread: Thread) => void;
    /** Opens a thread at what it asks. */
    onOpenNeed: (thread: Thread) => void;
    renaming: boolean;
    onCommitRename: (folderId: string, name: string) => void;
    onCancelRename: () => void;
    /** Absent where the user may not change the folder. */
    onContextMenu: ((folderId: string, position: { x: number; y: number }) => void) | undefined;
  },
) {
  const { area, collapsed, depth, fields, onContextMenu } = props;
  const { name } = area.group;
  const rowId = `group:${area.id}`;
  const rule = (
    <span
      aria-hidden
      className="h-px min-w-3 flex-1 bg-sidebar-border @max-[11rem]/thread-list:hidden"
    />
  );
  const threads = [...sidebarEntryThreads(area.entries), ...area.threads];
  const facts = useNeeds(threads, props.waitingCards);
  const asks = [
    ...useAttentionAmong(
      sidebarArcsOf(area.entries).map(({ group }) =>
        arcKey(group.homeProject.environmentId, group.id),
      ),
    ).values(),
  ];
  // Two arcs can share a thread, and a thread outside every arc speaks for itself.
  const inArcs = new Set(sidebarArcsOf(area.entries).flatMap(({ threads }) => threads));
  const outside = facts.needs.flatMap(({ of }) => (inArcs.has(of) ? [] : [of]));
  const needsYou = new Set([
    ...asks.flatMap((arc) => arc.needsYou),
    ...threadAsks(outside, {
      threads: outside,
      live: new Set(outside.map(({ environmentId }) => environmentId)),
      questionsOn: [...props.waitingCards] as EnvironmentId[],
    }).map(({ id }) => id),
  ]).size;
  const blocked = new Set(asks.flatMap((arc) => arc.blocked)).size;
  const lastKnown = isLastKnown(area.group);
  const [part] = sidebarArcSummary({
    ...facts,
    needsYou,
    blocked,
    goals: { done: 0, total: 0 },
    paused: false,
    stopped: null,
  });
  const urgent = collapsed ? facts.urgent : null;
  const symbols = collapsed && fields.symbols ? orderArcSymbols(facts.symbols) : [];
  const status =
    collapsed && fields.summary && part ? (
      <span
        className={cn(
          "shrink-0 text-xs leading-5",
          SUMMARY_CLASS_NAME[part.tone === "blocked" && lastKnown ? "quiet" : part.tone],
        )}
      >
        {part.text}
      </span>
    ) : null;
  return (
    <li
      data-testid="sidebar-area-heading"
      data-sidebar-group-header={props.dropGroup}
      data-sidebar-needs={urgent ? JSON.stringify(facts.needKeys) : undefined}
      className={cn(
        "group/folder relative mt-3 list-none first:mt-0",
        // Its own edge starts at its name; the one of the folder around it runs past.
        depth === 0
          ? !collapsed && sidebarFolderEdge(1, "before:top-0.5 before:rounded-ss-sm")
          : [
              "ms-2 before:pointer-events-none before:absolute before:-start-3 before:-top-3.5 before:bottom-0 before:-z-10 before:border-s-4 before:border-sidebar-folder-edge",
              !collapsed &&
                "after:pointer-events-none after:absolute after:-start-1 after:top-0.5 after:bottom-0 after:rounded-ss-sm after:border-s-4 after:border-sidebar-folder-edge",
            ],
      )}
    >
      {props.renaming ? (
        <div className="flex h-6 items-center bg-sidebar px-2">
          <FolderNameInput
            name={name}
            onCommit={(name) => props.onCommitRename(area.id, name)}
            onCancel={props.onCancelRename}
          />
        </div>
      ) : (
        <button
          type="button"
          ref={(row) => (row === null ? undefined : props.revealOpenThread?.(row))}
          data-sidebar-row={rowId}
          data-sidebar-parent={props.parentRow}
          aria-expanded={!collapsed}
          aria-current={props.openThreadOutline !== undefined || undefined}
          aria-label={name}
          aria-description={
            [collapsed && needsYou > 0 && "Needs you", lastKnown && LAST_KNOWN]
              .filter(Boolean)
              .join(". ") || undefined
          }
          onClick={() => props.onToggle(area.id)}
          onContextMenu={(event: MouseEvent) => {
            if (!onContextMenu) return;
            event.preventDefault();
            onContextMenu(area.id, { x: event.clientX, y: event.clientY });
          }}
          {...dragProps(area.id, props.drag)}
          className={cn(
            "flex h-6 w-full scroll-my-12 cursor-pointer items-center justify-center gap-2 rounded-md px-2 text-xs font-medium text-sidebar-muted-foreground outline-none hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            activeThreadBorder(props.openThreadOutline),
          )}
        >
          {rule}
          {/* The count wraps out of sight before the name loses a letter. */}
          <span className="flex h-6 min-w-0 flex-wrap items-center justify-center gap-x-2 overflow-hidden leading-6">
            <span className="flex max-w-full min-w-0 items-center gap-1.5 px-1">
              <SidebarFolderMark open={!collapsed} lastKnown={lastKnown} />
              {!lastKnown ? (
                <span className="min-w-0 truncate">{name}</span>
              ) : (
                <Tooltip>
                  <TooltipTrigger render={<span className="min-w-0 truncate" />}>
                    {name}
                  </TooltipTrigger>
                  <TooltipPopup side="top">
                    <p className="font-medium">{name}</p>
                    <p>{LAST_KNOWN}</p>
                  </TooltipPopup>
                </Tooltip>
              )}
              {collapsed ? (
                <>
                  <FolderMark
                    {...{
                      symbols,
                      status: "needs you",
                      count: needsYou,
                      text: arcNeedsText(needsYou),
                    }}
                  />
                  <FolderMark
                    {...{
                      symbols,
                      status: "blocked",
                      count: blocked,
                      text: blockedText(blocked, lastKnown),
                      lastKnown,
                    }}
                  />
                </>
              ) : null}
              <ChevronDownIcon
                aria-hidden
                className={cn("size-3 shrink-0", collapsed && "-rotate-90")}
              />
            </span>
            {symbols.length === 0 ? status : null}
          </span>
          {rule}
        </button>
      )}
      {onContextMenu && !props.renaming ? (
        <span className="absolute end-1 top-0 flex h-6 items-center bg-sidebar opacity-0 focus-within:opacity-100 group-hover/folder:opacity-100 pointer-coarse:opacity-100">
          <Button
            data-sidebar-action-for={rowId}
            size="icon-micro"
            variant="ghost-muted"
            aria-label={`${name} folder actions`}
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              onContextMenu(area.id, { x: rect.left, y: rect.bottom });
            }}
          >
            <EllipsisIcon aria-hidden />
          </Button>
        </span>
      ) : null}
      {symbols.length > 0 ? (
        <div className="flex min-w-0 flex-wrap items-center justify-center gap-x-2 px-2 pb-1">
          <FolderSymbols
            symbols={symbols}
            shown={SYMBOLS_SHOWN_FOLDER}
            onOpenThread={props.onOpenThread}
          />
          {status}
        </div>
      ) : null}
      {urgent && fields.closedNeed ? (
        <SidebarNeedLine
          need={urgent.need}
          onOpen={() => props.onOpenNeed(urgent.of)}
          className="mx-auto px-2 pb-1"
        />
      ) : null}
    </li>
  );
}, sameProps);

/** Rounds off the edge of an open folder, and of one in it beside the outer edge going on. */
export function SidebarAreaEnd({ id, nested }: { id: string; nested: boolean }) {
  return (
    <li
      aria-hidden
      data-sidebar-entry-end={id}
      className={cn(
        "pointer-events-none relative list-none before:absolute before:-top-1.5 before:-z-10 before:h-3 before:rounded-es-sm before:border-s-4 before:border-sidebar-folder-edge",
        nested
          ? "ms-2 h-3.5 before:-start-1 after:absolute after:-start-3 after:-top-1.5 after:bottom-0 after:-z-10 after:border-s-4 after:border-sidebar-folder-edge"
          : "mb-2 h-1.5 before:-start-1",
      )}
    />
  );
}

/**
 * Counts the rows that need the user above and below what the list shows, and goes to the nearest.
 * It reads the rows' own marks, so it covers whatever the view puts a need on.
 */
export function SidebarHiddenNeeds({
  listRef,
  dragging,
  onReveal,
}: {
  /** The strips cover drop places at the edges, so they step aside. */
  dragging: boolean;
  listRef: RefObject<HTMLElement | null>;
  /** Opens whatever closes the thread in, then shows its row. */
  onReveal: (threadKey: string) => void;
}) {
  const [hidden, setHidden] = useState({ above: 0, below: 0 });
  // The bar of the selected threads floats over the lower end, so that strip reaches above it.
  const hasBar = useThreadSelectionStore((state) => state.selectedThreadKeys.size > 0);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- measures rows against the scroll viewport as it scrolls and as rows change
  useEffect(() => {
    const list = listRef.current;
    const viewport = list?.closest<HTMLElement>('[data-slot="scroll-area-viewport"]');
    if (!list || !viewport) return;
    const pending = { frame: 0 };
    const measure = () => {
      pending.frame = 0;
      const { above, below } = hiddenNeeds(list, viewport);
      setHidden((current) =>
        current.above === above.length && current.below === below.length
          ? current
          : { above: above.length, below: below.length },
      );
    };
    const schedule = () => {
      if (pending.frame === 0) pending.frame = requestAnimationFrame(measure);
    };
    schedule();
    viewport.addEventListener("scroll", schedule, { passive: true });
    const mutations = new MutationObserver(schedule);
    mutations.observe(list, {
      childList: true,
      subtree: true,
      attributeFilter: ["data-sidebar-needs"],
    });
    const stopResize = observeResize(viewport, schedule);
    return () => {
      cancelAnimationFrame(pending.frame);
      viewport.removeEventListener("scroll", schedule);
      mutations.disconnect();
      stopResize();
    };
  }, [listRef]);
  const reveal = (side: "above" | "below") => {
    const list = listRef.current;
    const viewport = list?.closest<HTMLElement>('[data-slot="scroll-area-viewport"]');
    if (!list || !viewport) return;
    const keys = hiddenNeeds(list, viewport)[side];
    const nearest = side === "above" ? keys.at(-1) : keys[0];
    if (nearest !== undefined) onReveal(nearest);
  };
  return (
    <>
      {(["above", "below"] as const).map((side) =>
        dragging || hidden[side] === 0 ? null : (
          <div
            key={side}
            className={cn(
              "pointer-events-none sticky z-30 -mx-2 flex h-0",
              side === "above" ? "top-0 order-first items-start" : "bottom-0 order-last items-end",
            )}
          >
            <button
              type="button"
              onClick={() => reveal(side)}
              // A solid edge to the list, not a badge over a row. The spare height is where the list fades.
              className={cn(
                "pointer-events-auto flex w-full shrink-0 cursor-pointer justify-center gap-1 border-sidebar-border bg-sidebar px-4 text-xs leading-7 font-medium text-warning-foreground outline-none hover:underline focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                side === "above" ? "items-end border-b" : "items-start border-t",
                side === "below" && hasBar ? "h-19" : "h-10",
              )}
            >
              {side === "above" ? (
                <ArrowUpIcon aria-hidden className="size-3 h-7" />
              ) : (
                <ArrowDownIcon aria-hidden className="size-3 h-7" />
              )}
              {hidden[side]} {hidden[side] === 1 ? "needs" : "need"} you
            </button>
          </div>
        ),
      )}
    </>
  );
}

// The strip that reports hidden rows covers this much of the list.
const HIDDEN_NEEDS_EDGE_PX = 40;

/** The threads needing the user past each edge, each once, in list order. */
function hiddenNeeds(list: HTMLElement, viewport: HTMLElement) {
  const view = viewport.getBoundingClientRect();
  // With nothing left to scroll that way the strip goes, so a row it covered is never lost.
  const canRise = viewport.scrollTop > 0;
  const canFall = viewport.scrollTop + viewport.clientHeight < viewport.scrollHeight - 1;
  const above = new Set<string>();
  const below = new Set<string>();
  for (const row of list.querySelectorAll<HTMLElement>("[data-sidebar-needs]")) {
    const box = row.getBoundingClientRect();
    const middle = box.top + box.height / 2;
    const side =
      canRise && middle < view.top + HIDDEN_NEEDS_EDGE_PX
        ? above
        : canFall && middle > view.bottom - HIDDEN_NEEDS_EDGE_PX
          ? below
          : null;
    if (side === null) continue;
    for (const key of JSON.parse(row.dataset.sidebarNeeds ?? "[]") as string[]) side.add(key);
  }
  return { above: [...above], below: [...below] };
}
