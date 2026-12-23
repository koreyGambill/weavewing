import { scopedThreadKey, scopeThreadRef } from "@weave/client-runtime/environment";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/models";
import { threadWorkStatus, WORK_STATUS } from "@weave/client-runtime/work-status";
import { ArrowDownIcon, ArrowUpIcon, ChevronDownIcon, EllipsisIcon } from "lucide-react";
import {
  type DragEvent,
  memo,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from "react";

import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { useUiStateStore } from "../../uiStateStore";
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
  mostUrgentNeed,
  sidebarArcsOf,
  sidebarArcSummary,
  type SidebarArc,
  type SidebarArcArea,
  type SidebarArcSummaryPart,
  type SidebarNeed,
  orderArcSymbols,
  PAUSED,
  sidebarEntryThreads,
  type SidebarArcSymbol,
  sidebarThreadNeed,
} from "./sidebarArcs.logic";
import { useOpenGoals } from "./useOpenGoals";
import type { SidebarFields } from "./sidebarFields";
import { arcGoalsText, SidebarArcMark, SidebarFolderMark } from "./SidebarHeadingMarks";
import { MAX_SIDEBAR_THREAD_GROUP_NAME_LENGTH } from "./sidebarThreadGroups.logic";
import {
  activeThreadBorder,
  SIDEBAR_ARC_LINE,
  SIDEBAR_NEED_CLASS_NAME,
  type SidebarFolderDepth,
  sidebarFolderEdge,
} from "./sidebarRowStyles";

type Thread = EnvironmentThreadShell;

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
  /** Under a heading, goes to what the line asks. A row opens its thread itself. */
  onOpen?: (() => void) | undefined;
  className?: string | undefined;
}) {
  const Line = onOpen ? "button" : "span";
  return (
    <Line
      {...(onOpen ? { type: "button" as const, onClick: onOpen } : {})}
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

/** Marks a heading where no symbol or row does. Words can wrap out of sight. */
function HeadingMark({ status, text }: { status: "needs you" | "blocked"; text?: string }) {
  return (
    <span className="relative z-10 ms-1.5 flex h-5 shrink-0 items-center">
      <WorkStatusMark status={status} text={text} size="xs" />
    </span>
  );
}

/** Whether some blocked goal has no thread among these that shows it. */
const hidesBlocked = (blocked: number, symbols: ReadonlyArray<SidebarArcSymbol<Thread>>) =>
  blocked > 0 && !symbols.some(({ state }) => state === "blocked");

const blockedText = (blocked: number) => `${blocked} blocked ${blocked === 1 ? "goal" : "goals"}`;

export function useThreadStates(threads: readonly Thread[], waitingCards: ReadonlySet<string>) {
  const visitedLocally = useUiStateStore((state) => state.threadLastVisitedAtById);
  const goalsOf = useOpenGoals();
  return threads.map((thread) => {
    const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
    const seen = {
      ...thread,
      lastVisitedAt: resolveThreadLastVisitedAt(thread.lastVisitedAt, visitedLocally[key]),
    };
    const status = resolveSidebarRowStatus(seen);
    const need = sidebarThreadNeed(thread, status, waitingCards.has(thread.environmentId));
    return {
      of: thread,
      need,
      state: threadWorkStatus({
        needsYou: need !== null,
        working: status === "working" || status === "preparing",
        waiting: status === "waiting",
        finished: status === "ready" && hasUnseenCompletion(seen),
        goals: goalsOf(thread),
      }),
    };
  });
}

/** What the user has to do among these threads, read the way their rows read it. */
export function useNeeds(threads: readonly Thread[], waitingCards: ReadonlySet<string>) {
  const states = useThreadStates(threads, waitingCards);
  const needs = states.flatMap(({ of, need }) => (need === null ? [] : [{ of, need }]));
  return {
    symbols: states.map(({ of, state }) => ({ thread: of, state })),
    urgent: mostUrgentNeed(needs),
    needKeys: needs.map(({ of }) => scopedThreadKey(scopeThreadRef(of.environmentId, of.id))),
    needsYou: needs.length,
    working: states.filter(({ state }) => state === "working").length,
    finished: states.filter(({ state }) => state === "done").length,
  };
}

function SymbolGlyph({ thread, state }: SidebarArcSymbol<Thread>) {
  return (
    <span className="flex h-5 shrink-0 items-center gap-0.75 px-0.5">
      <ThreadGlyph
        threadId={thread.id}
        seed={thread.glyphSeed}
        working={state === "working"}
        decorative
        tight
        className={cn("size-3.5", state === null && "opacity-60")}
      />
      {state === null ? null : <WorkStatusMark status={state} size="xs" decorative />}
    </span>
  );
}

const SYMBOLS_SHOWN = 4;
const SYMBOLS_SHOWN_NARROW = 3;
/** Beside the name, which matters more. */
const SYMBOLS_SHOWN_COMPACT = 2;
const SYMBOLS_SHOWN_FOLDER = 6;

function SymbolButton({
  symbol: { thread, state },
  onOpenThread,
  className,
  place,
  row,
}: {
  symbol: SidebarArcSymbol<Thread>;
  onOpenThread: (thread: Thread) => void;
  className?: string | undefined;
  /** Where the thread's full row is. */
  place?: string | undefined;
  /** Makes it a row of its own for the arrow keys. */
  row?: { readonly id: string; readonly parent: string } | undefined;
}) {
  const label = state === null ? null : WORK_STATUS[state].word;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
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
        <SymbolGlyph thread={thread} state={state} />
      </TooltipTrigger>
      <TooltipPopup side="top">
        {thread.title}
        {label ? <span className="text-muted-foreground"> · {label}</span> : null}
      </TooltipPopup>
    </Tooltip>
  );
}

/** The threads of an arc whose rows are not showing: who is in it, and who is busy. */
function ArcSymbols({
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

/** Most pressing first on one line. A part that does not fit wraps out of sight whole. */
function Summary({ parts }: { parts: readonly SidebarArcSummaryPart[] }) {
  return (
    <span className="flex h-4 min-w-18 flex-1 basis-18 flex-wrap overflow-hidden text-xs leading-4">
      {parts.map((part, index) => (
        <span key={part.tone + part.text} className="max-w-full truncate">
          {index > 0 ? (
            <span className="whitespace-pre text-sidebar-muted-foreground"> · </span>
          ) : null}
          <span className={SUMMARY_CLASS_NAME[part.tone]}>{part.text}</span>
        </span>
      ))}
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

/**
 * An arc's name over one line saying how its work is going. A closed arc also says what its most
 * urgent thread needs. Its symbols show who is in it and who is busy.
 */
export const SidebarArcHeading = memo(function SidebarArcHeading(
  props: HeadingProps & {
    arc: SidebarArc<Thread>;
    compact: boolean;
    /** The tree row of the open folder it is in. */
    parentRow: string | undefined;
    depth: SidebarFolderDepth;
    fields: SidebarFields;
    onOpenThread: (thread: Thread) => void;
    /** Opens a thread at what it asks. */
    onOpenNeed: (thread: Thread) => void;
    onContextMenu: (arc: SidebarArc<Thread>, position: { x: number; y: number }) => void;
  },
) {
  const { arc, collapsed, compact, fields, onOpenThread } = props;
  // An arc speaks for all its threads, wherever their full rows are.
  const facts = useNeeds([...arc.threads, ...arc.elsewhere], props.waitingCards);
  // A need is told once, by the arc that lists its thread. The others only mark its symbol.
  const own = useNeeds(arc.threads, props.waitingCards);
  const everyPart = sidebarArcSummary({
    ...facts,
    needsYou: own.needsYou,
    goals: arc.goals,
    paused: arc.group.status === "paused",
  });
  const parts = fields.summary ? everyPart : [];
  // Beside symbols, which show who works and who finished, the words say the rest.
  const words = parts.filter(({ tone }) => tone !== "working" && tone !== "finished");
  const shownSymbols = compact ? SYMBOLS_SHOWN_COMPACT : SYMBOLS_SHOWN;
  // On the name's own line, words about rows that are in sight would only cut the name short.
  const [beside] = collapsed ? parts : parts.filter(({ text }) => text === PAUSED);
  const holdsOpenThread = props.openThreadOutline !== undefined;
  const urgent = collapsed ? own.urgent : null;
  // Open, the rows below carry the same symbols, and the words have the line to themselves.
  const symbols = collapsed && fields.symbols ? orderArcSymbols(facts.symbols) : [];
  // Open, a goal's thread carries the mark on its row, wherever that is.
  const marksBlocked = hidesBlocked(
    arc.goals.blocked,
    collapsed ? symbols.slice(0, shownSymbols) : own.symbols,
  );
  return (
    <li
      data-testid="sidebar-arc-heading"
      data-sidebar-group-header={props.dropGroup}
      data-sidebar-needs={urgent ? JSON.stringify(own.needKeys) : undefined}
      className={cn(
        "relative list-none first:mt-0",
        // Nothing indents its rows, so space above sets a heading apart.
        compact ? "mt-2" : "mt-3",
        sidebarFolderEdge(props.depth, compact ? "before:-top-3.5" : "before:-top-4.5"),
        // Open, its line starts at the arc itself, as a folder's edge does.
        !collapsed && cn(SIDEBAR_ARC_LINE, "after:top-1 after:rounded-t-sm"),
      )}
      {...dragProps(arc.id, props.drag)}
    >
      <div
        className={cn(
          "group/arc relative flex items-start gap-x-1.5 rounded-md py-1 ps-3 pe-2 hover:bg-sidebar-row-hover",
          // In a narrow list the status takes its own line, so the name keeps the width.
          compact && "@max-[15rem]/thread-list:flex-wrap",
          holdsOpenThread && "bg-sidebar-row-active",
          activeThreadBorder(props.openThreadOutline),
        )}
        onContextMenu={(event: MouseEvent) => {
          event.preventDefault();
          props.onContextMenu(arc, { x: event.clientX, y: event.clientY });
        }}
      >
        <span className="flex h-5 w-4.5 shrink-0 items-center justify-center">
          <SidebarArcMark goals={arc.goals} onClick={() => props.onToggle(arc.id)} />
        </span>
        <div className="min-w-0 flex-1">
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  ref={(row) => (row === null ? undefined : props.revealOpenThread?.(row))}
                  data-sidebar-row={`group:${arc.id}`}
                  data-sidebar-parent={props.parentRow}
                  aria-expanded={!collapsed}
                  aria-current={holdsOpenThread || undefined}
                  aria-description={arcGoalsText(arc.goals)}
                  onClick={() => props.onToggle(arc.id)}
                  // The whole heading is the target; its symbols sit above it.
                  className="flex w-full scroll-my-12 cursor-pointer text-start outline-none after:absolute after:inset-0 after:rounded-md focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring"
                />
              }
            >
              <span className="min-w-0 truncate text-sm leading-5 font-semibold tracking-tight text-sidebar-foreground">
                {arc.group.name}
              </span>
              {urgent && symbols.length === 0 ? <HeadingMark status="needs you" /> : null}
              {marksBlocked ? (
                <HeadingMark status="blocked" text={blockedText(arc.goals.blocked)} />
              ) : null}
              <ChevronDownIcon
                aria-hidden
                className={cn(
                  // The ring and the line already show what is open, so the name keeps this room.
                  "ms-1 mt-1 hidden size-3 shrink-0 text-sidebar-foreground transition-transform motion-reduce:transition-none group-focus-within/arc:block group-hover/arc:block pointer-coarse:block",
                  collapsed && "-rotate-90",
                )}
              />
            </TooltipTrigger>
            <TooltipPopup side="right" align="start" className="max-w-72">
              <p className="font-medium">{arc.group.name}</p>
              {parts.length > 0 ? <p>{parts.map(({ text }) => text).join(" · ")}</p> : null}
              <p className="text-muted-foreground">
                Arc: an outcome, and the threads working towards it.
              </p>
            </TooltipPopup>
          </Tooltip>
          {compact ? null : symbols.length > 0 ? (
            // In a narrow list the words take their own line, so symbols never push them out.
            <div className="flex min-w-0 flex-wrap items-center gap-x-2">
              <ArcSymbols symbols={symbols} shown={shownSymbols} onOpenThread={onOpenThread} />
              {parts.length > 0 ? (
                <Summary parts={words.length > 0 ? words : parts.slice(0, 1)} />
              ) : null}
            </div>
          ) : parts.length > 0 ? (
            <Summary parts={parts} />
          ) : null}
          {urgent && fields.closedNeed ? (
            <SidebarNeedLine
              need={urgent.need}
              onOpen={() => props.onOpenNeed(urgent.of)}
              className="mt-0.5"
            />
          ) : null}
        </div>
        {compact && (symbols.length > 0 || beside) ? (
          <span className="flex shrink-0 @max-[15rem]/thread-list:basis-full @max-[15rem]/thread-list:ps-6">
            {symbols.length > 0 ? (
              <ArcSymbols symbols={symbols} shown={shownSymbols} onOpenThread={onOpenThread} />
            ) : beside ? (
              <span className={cn("text-xs leading-5", SUMMARY_CLASS_NAME[beside.tone])}>
                {beside.text}
              </span>
            ) : null}
          </span>
        ) : null}
      </div>
    </li>
  );
});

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
});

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
  const blocked = sidebarArcsOf(area.entries).reduce((sum, { goals }) => sum + goals.blocked, 0);
  const [part] = sidebarArcSummary({
    ...facts,
    goals: { done: 0, total: 0, blocked },
    paused: false,
  });
  const urgent = collapsed ? facts.urgent : null;
  const symbols = collapsed && fields.symbols ? orderArcSymbols(facts.symbols) : [];
  const marksBlocked = collapsed && hidesBlocked(blocked, symbols.slice(0, SYMBOLS_SHOWN_FOLDER));
  const status =
    collapsed && fields.summary && part ? (
      <span className={cn("shrink-0 text-xs leading-5", SUMMARY_CLASS_NAME[part.tone])}>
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
          aria-description={urgent ? "Needs you" : undefined}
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
              <SidebarFolderMark open={!collapsed} />
              <span className="min-w-0 truncate">{name}</span>
              {urgent && symbols.length === 0 ? <HeadingMark status="needs you" /> : null}
              {marksBlocked ? <HeadingMark status="blocked" text={blockedText(blocked)} /> : null}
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
          <ArcSymbols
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
});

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
                "pointer-events-auto flex h-10 w-full shrink-0 cursor-pointer justify-center gap-1 border-sidebar-border bg-sidebar px-4 text-xs leading-7 font-medium text-warning-foreground outline-none hover:underline focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                side === "above" ? "items-end border-b" : "items-start border-t",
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
