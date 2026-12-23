import { scopedThreadKey, scopeThreadRef } from "@weave/client-runtime/environment";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/models";
import { ArrowDownIcon, ArrowUpIcon, ChevronDownIcon, EllipsisIcon } from "lucide-react";
import {
  type DragEvent,
  Fragment,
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
import type { SidebarLook } from "../../hooks/useSidebarList";
import { useUiStateStore } from "../../uiStateStore";
import {
  hasUnseenCompletion,
  resolveSidebarRowStatus,
  resolveThreadLastVisitedAt,
} from "../Sidebar.logic";
import { ThreadGlyph } from "../ThreadGlyph";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  mostUrgentNeed,
  sidebarArcSummary,
  type SidebarArc,
  type SidebarArcArea,
  type SidebarArcSummaryPart,
  type SidebarNeed,
  orderArcSymbols,
  type SidebarArcSymbol,
  sidebarThreadNeed,
} from "./sidebarArcs.logic";
import type { SidebarFields } from "./sidebarFields";
import { MAX_SIDEBAR_THREAD_GROUP_NAME_LENGTH } from "./sidebarThreadGroups.logic";
import {
  activeThreadBorder,
  SIDEBAR_ARC_INDENT,
  SIDEBAR_NEED_CLASS_NAME,
  sidebarAreaPart,
} from "./sidebarRowStyles";

type Thread = EnvironmentThreadShell;

const SUMMARY_CLASS_NAME: Record<SidebarArcSummaryPart["tone"], string> = {
  need: "font-medium text-warning-foreground",
  working: "text-info-foreground",
  finished: "text-success-foreground",
  quiet: "text-sidebar-muted-foreground",
};

/** Where a row sits on its arc's trail. */
export type SidebarTrail = "member" | "last";

const FLAT_TRAIL =
  "pointer-events-none absolute start-[calc(--spacing(4)-0.5px)] z-10 w-0.5 rounded-full bg-sidebar-foreground/25";
const NO_ROOM_FOR_TRAIL = "@max-[11rem]/thread-list:hidden";
const TRAIL = "pointer-events-none absolute start-4 z-10 w-px bg-sidebar-foreground/20";

/** The line that joins an arc's rows, down from its heading. */
export function SidebarArcTrail({
  place,
  look,
  short = false,
}: {
  place: SidebarTrail;
  look: SidebarLook;
  /** Meets the middle of a short row or a link. */
  short?: boolean;
}) {
  if (look === "flat") {
    // Runs through the icons, which sit under the arc's arrow.
    return (
      <>
        <span aria-hidden className={cn(FLAT_TRAIL, "-top-px", short ? "h-1" : "h-2")} />
        {place === "member" ? (
          <span
            aria-hidden
            className={cn(FLAT_TRAIL, "-bottom-px", short ? "top-5.5" : "top-6.5")}
          />
        ) : null}
      </>
    );
  }
  return (
    <>
      {place === "member" ? (
        <span aria-hidden className={cn(TRAIL, NO_ROOM_FOR_TRAIL, "-top-px -bottom-px")} />
      ) : null}
      <span
        aria-hidden
        className={cn(
          "pointer-events-none absolute start-4 -top-px z-10 w-2.5 rounded-es-md border-s border-b border-sidebar-foreground/20 @max-[15rem]/thread-list:w-1",
          NO_ROOM_FOR_TRAIL,
          short ? "h-3.25" : "h-4.25",
          place === "member" && "border-s-transparent",
        )}
      />
    </>
  );
}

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

/** Marks a closed heading that needs the user while its words and symbols are switched off. */
function NeedDot() {
  return (
    <span className="flex h-5 shrink-0 items-center">
      <span aria-hidden className="size-1.5 rounded-full bg-warning" />
      <span className="sr-only">Needs you</span>
    </span>
  );
}

function useThreadStates(threads: readonly Thread[], waitingCards: ReadonlySet<string>) {
  const visitedLocally = useUiStateStore((state) => state.threadLastVisitedAtById);
  return threads.map((thread) => {
    const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
    const seen = {
      ...thread,
      lastVisitedAt: resolveThreadLastVisitedAt(thread.lastVisitedAt, visitedLocally[key]),
    };
    const status = resolveSidebarRowStatus(seen);
    return {
      of: thread,
      need: sidebarThreadNeed(thread, status, waitingCards.has(thread.environmentId)),
      working: status === "working" || status === "preparing",
      finished: status === "ready" && hasUnseenCompletion(seen),
    };
  });
}

function useNeeds(threads: readonly Thread[], waitingCards: ReadonlySet<string>) {
  const states = useThreadStates(threads, waitingCards);
  const needs = states.flatMap(({ of, need }) => (need === null ? [] : [{ of, need }]));
  return {
    symbols: states.map(({ of, need, working, finished }) => ({
      thread: of,
      state:
        need !== null
          ? ("need" as const)
          : working
            ? ("working" as const)
            : finished
              ? ("finished" as const)
              : ("quiet" as const),
    })),
    urgent: mostUrgentNeed(needs),
    needKeys: needs.map(({ of }) => scopedThreadKey(scopeThreadRef(of.environmentId, of.id))),
    needsYou: needs.length,
    working: states.filter((state) => state.working && state.need === null).length,
    finished: states.filter((state) => state.finished && state.need === null).length,
  };
}

const SYMBOL_LABEL = {
  need: "Needs you",
  working: "Working",
  finished: "Finished",
  quiet: null,
} as const;
function SymbolGlyph({ thread, state }: SidebarArcSymbol<Thread>) {
  return (
    <span className="relative flex size-5 shrink-0 items-center justify-center">
      <ThreadGlyph
        threadId={thread.id}
        seed={thread.glyphSeed}
        working={state === "working"}
        decorative
        tight
        className={cn("size-3.5", state === "quiet" && "opacity-60")}
      />
      {state === "need" || state === "finished" ? (
        <span
          aria-hidden
          className={cn(
            "absolute end-0 top-0 size-1.5 rounded-full ring-2 ring-sidebar",
            state === "need" ? "bg-warning" : "bg-success",
          )}
        />
      ) : null}
    </span>
  );
}

const SYMBOLS_SHOWN = 4;
const SYMBOLS_SHOWN_NARROW = 3;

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
      {symbols.slice(0, shown).map(({ thread, state }, index) => {
        const label = SYMBOL_LABEL[state];
        return (
          <Tooltip key={`${thread.environmentId}:${thread.id}`}>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  aria-label={`Open ${thread.title}${label ? `, ${label.toLowerCase()}` : ""}`}
                  onClick={() => onOpenThread(thread)}
                  className={cn(
                    "pointer-events-auto relative flex size-5 cursor-pointer items-center justify-center rounded outline-none hover:bg-sidebar-row-active focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    index >= narrow && "@max-[13rem]/thread-list:hidden",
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
      })}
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

export interface SidebarArcReorder {
  readonly onDragStart: (id: string, event: DragEvent) => void;
  readonly onDragOver: (id: string, side: "before" | "after") => void;
  readonly onDrop: (id: string, side: "before" | "after") => void;
  readonly onDragEnd: () => void;
}

const dropSideOf = (event: DragEvent<HTMLElement>) => {
  const box = event.currentTarget.getBoundingClientRect();
  return event.clientY < box.top + box.height / 2 ? ("before" as const) : ("after" as const);
};

const reorderProps = (id: string, reorder: SidebarArcReorder | null) =>
  reorder === null
    ? {}
    : {
        draggable: true,
        onDragStart: (event: DragEvent) => reorder.onDragStart(id, event),
        onDragOver: (event: DragEvent<HTMLElement>) => {
          event.preventDefault();
          reorder.onDragOver(id, dropSideOf(event));
        },
        onDrop: (event: DragEvent<HTMLElement>) => {
          event.preventDefault();
          reorder.onDrop(id, dropSideOf(event));
        },
        onDragEnd: reorder.onDragEnd,
      };

function DropLine({ side }: { side: "before" | "after" | null }) {
  if (side === null) return null;
  return (
    <span
      aria-hidden
      className={cn(
        "pointer-events-none absolute inset-x-1 z-20 h-0.5 rounded-full bg-primary",
        side === "before" ? "-top-0.5" : "-bottom-0.5",
      )}
    />
  );
}

interface HeadingProps {
  collapsed: boolean;
  look: SidebarLook;
  waitingCards: ReadonlySet<string>;
  openThreadOutline?: "green" | "yellow" | undefined;
  revealOpenThread?: ((row: HTMLElement) => (() => void) | undefined) | undefined;
  onToggle: (id: string) => void;
  /** Opens a thread at what it asks. */
  onOpenNeed: (thread: Thread) => void;
  reorder: SidebarArcReorder | null;
  dropSide: "before" | "after" | null;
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
    /** Part of an open group. */
    inArea: boolean;
    fields: SidebarFields;
    onOpenThread: (thread: Thread) => void;
    onContextMenu: (arc: SidebarArc<Thread>, position: { x: number; y: number }) => void;
  },
) {
  const { arc, collapsed, compact, fields, look, onOpenThread } = props;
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
  const words = parts.filter(({ tone }) => tone === "need" || tone === "quiet");
  const holdsOpenThread = props.openThreadOutline !== undefined;
  const urgent = collapsed ? own.urgent : null;
  // Open, the rows below carry the same symbols, and the words have the line to themselves.
  const symbols = collapsed && fields.symbols ? orderArcSymbols(facts.symbols) : [];
  return (
    <li
      data-testid="sidebar-arc-heading"
      data-sidebar-group-header={props.dropGroup}
      data-sidebar-needs={urgent ? JSON.stringify(own.needKeys) : undefined}
      className={cn(
        "relative list-none first:mt-0",
        // Without an indent below it, a heading needs more room to stand apart from its rows.
        look === "flat" ? (compact ? "mt-2" : "mt-3") : compact ? "mt-1" : "mt-2",
        props.inArea &&
          sidebarAreaPart(
            look,
            look === "flat"
              ? compact
                ? "before:-top-2.25"
                : "before:-top-3.25"
              : compact
                ? "before:-top-1.25"
                : "before:-top-2.25",
          ),
      )}
      {...reorderProps(arc.id, props.reorder)}
    >
      <DropLine side={props.dropSide} />
      {collapsed ? null : (
        <span
          aria-hidden
          className={cn(
            look === "flat" ? FLAT_TRAIL : cn(TRAIL, NO_ROOM_FOR_TRAIL),
            "top-6 -bottom-px",
          )}
        />
      )}
      <div
        className={cn(
          "group/arc relative flex items-start gap-x-1.5 rounded-md px-2 py-1 hover:bg-sidebar-row-hover",
          // In a narrow list the status takes its own line, so the name keeps the width.
          compact && "@max-[13rem]/thread-list:flex-wrap",
          holdsOpenThread && "bg-sidebar-row-active",
          activeThreadBorder(props.openThreadOutline),
        )}
      >
        <span className="flex h-5 w-4.5 shrink-0 items-center justify-center">
          <ChevronDownIcon
            aria-hidden
            className={cn(
              "size-3.5 text-sidebar-muted-foreground transition-transform motion-reduce:transition-none group-hover/arc:text-sidebar-foreground",
              collapsed && "-rotate-90",
            )}
          />
        </span>
        <div className="min-w-0 flex-1">
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  ref={(row) => (row === null ? undefined : props.revealOpenThread?.(row))}
                  data-sidebar-row={`group:${arc.id}`}
                  aria-expanded={!collapsed}
                  aria-current={holdsOpenThread || undefined}
                  onClick={() => props.onToggle(arc.id)}
                  onContextMenu={(event: MouseEvent) => {
                    event.preventDefault();
                    props.onContextMenu(arc, { x: event.clientX, y: event.clientY });
                  }}
                  // The whole heading is the target; its symbols sit above it.
                  className="flex w-full scroll-my-12 cursor-pointer text-start outline-none after:absolute after:inset-0 after:rounded-md focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring"
                />
              }
            >
              <span className="min-w-0 flex-1 truncate text-sm leading-5 font-semibold tracking-tight text-sidebar-foreground">
                {arc.group.name}
              </span>
            </TooltipTrigger>
            <TooltipPopup side="right" align="start" className="max-w-72">
              <p className="font-medium">{arc.group.name}</p>
              {parts.length > 0 ? <p>{parts.map(({ text }) => text).join(" · ")}</p> : null}
            </TooltipPopup>
          </Tooltip>
          {compact ? null : symbols.length > 0 ? (
            // In a narrow list the words take their own line, so symbols never push them out.
            <div className="flex min-w-0 flex-wrap items-center gap-x-2">
              <ArcSymbols symbols={symbols} shown={SYMBOLS_SHOWN} onOpenThread={onOpenThread} />
              <Summary parts={words.length > 0 ? words : parts.slice(0, 1)} />
            </div>
          ) : parts.length > 0 ? (
            <Summary parts={parts} />
          ) : null}
          {urgent && fields.need ? (
            <SidebarNeedLine
              need={urgent.need}
              onOpen={() => props.onOpenNeed(urgent.of)}
              className="mt-0.5"
            />
          ) : null}
        </div>
        {compact && (symbols.length > 0 || parts[0]) ? (
          <span className="flex shrink-0 @max-[13rem]/thread-list:basis-full @max-[13rem]/thread-list:ps-6">
            {symbols.length > 0 ? (
              <ArcSymbols
                symbols={symbols}
                shown={SYMBOLS_SHOWN_NARROW}
                onOpenThread={onOpenThread}
              />
            ) : parts[0] ? (
              <span className={cn("text-xs leading-5", SUMMARY_CLASS_NAME[parts[0].tone])}>
                {parts[0].text}
              </span>
            ) : null}
          </span>
        ) : null}
        {urgent && !fields.need && symbols.length === 0 && parts.length === 0 ? <NeedDot /> : null}
      </div>
    </li>
  );
});

export interface SidebarArcLinkGroup {
  /** Where the full rows are: another arc's name, or a section. */
  readonly place: string;
  readonly threads: readonly Thread[];
  readonly onGoToPlace: (() => void) | undefined;
}

/** An arc's threads whose full rows are elsewhere: quiet lines under a note that says where. */
export const SidebarArcLinks = memo(function SidebarArcLinks({
  groups,
  look,
  inArea,
  parentRow,
  waitingCards,
  onOpenThread,
}: {
  look: SidebarLook;
  inArea: boolean;
  groups: readonly SidebarArcLinkGroup[];
  parentRow: string;
  waitingCards: ReadonlySet<string>;
  onOpenThread: (thread: Thread) => void;
}) {
  const { symbols } = useNeeds(
    groups.flatMap(({ threads }) => threads),
    waitingCards,
  );
  const stateOf = new Map(symbols.map(({ thread, state }) => [thread, state]));
  const area = inArea && sidebarAreaPart(look);
  const flat = look === "flat";
  return groups.map(({ place, threads, onGoToPlace }, groupIndex) => (
    <Fragment key={place}>
      <li
        className={cn(
          "relative flex h-5 list-none items-end pe-2",
          flat ? "ps-8" : "ps-7.5 @max-[15rem]/thread-list:ps-5 @max-[11rem]/thread-list:ps-2",
          area,
        )}
      >
        <span
          aria-hidden
          className={cn(flat ? FLAT_TRAIL : cn(TRAIL, NO_ROOM_FOR_TRAIL), "-top-px -bottom-px")}
        />
        <button
          type="button"
          disabled={onGoToPlace === undefined}
          onClick={onGoToPlace}
          className="min-w-0 cursor-pointer truncate rounded-sm text-start text-2xs leading-4 text-sidebar-muted-foreground outline-none hover:text-sidebar-foreground hover:underline focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-default disabled:no-underline"
        >
          Listed in {place}
        </button>
      </li>
      {threads.map((thread, index) => {
        const state = stateOf.get(thread) ?? "quiet";
        const label = SYMBOL_LABEL[state];
        return (
          <li
            key={`${thread.environmentId}:${thread.id}`}
            data-testid="sidebar-arc-link"
            className={cn("relative list-none", !flat && SIDEBAR_ARC_INDENT, area)}
          >
            <SidebarArcTrail
              place={
                groupIndex === groups.length - 1 && index === threads.length - 1 ? "last" : "member"
              }
              look={look}
              short
            />
            <button
              type="button"
              data-sidebar-row={JSON.stringify([parentRow, thread.id])}
              data-sidebar-parent={parentRow}
              onClick={() => onOpenThread(thread)}
              aria-label={[thread.title, label?.toLowerCase(), `listed in ${place}`]
                .filter(Boolean)
                .join(", ")}
              className={cn(
                "flex h-6 w-full cursor-pointer items-center gap-1.5 rounded-md pe-2 text-start text-xs text-sidebar-muted-foreground outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                flat ? "ps-2" : "ps-1.5",
              )}
            >
              <span className="-mx-0.5 flex">
                <SymbolGlyph thread={thread} state={state} />
              </span>
              <span className="min-w-0 flex-1 truncate">{thread.title}</span>
            </button>
          </li>
        );
      })}
    </Fragment>
  ));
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
    fields: SidebarFields;
    renaming: boolean;
    onCommitRename: (folderId: string, name: string) => void;
    onCancelRename: () => void;
    /** Absent where the user may not change the folder. */
    onContextMenu: ((folderId: string, position: { x: number; y: number }) => void) | undefined;
  },
) {
  const { area, collapsed, fields, look, onContextMenu } = props;
  const rowId = `group:${area.id}`;
  const rule = (
    <span
      aria-hidden
      className="h-px min-w-3 flex-1 bg-sidebar-border @max-[11rem]/thread-list:hidden"
    />
  );
  const threads = [...area.arcs.flatMap((arc) => arc.threads), ...area.threads];
  const facts = useNeeds(threads, props.waitingCards);
  const [part] = sidebarArcSummary({
    ...facts,
    goals: { done: 0, total: 0 },
    paused: false,
  });
  const urgent = collapsed ? facts.urgent : null;
  return (
    <li
      data-testid="sidebar-area-heading"
      data-sidebar-group-header={props.dropGroup}
      data-sidebar-needs={urgent ? JSON.stringify(facts.needKeys) : undefined}
      className={cn(
        "group/folder relative mt-3 list-none first:mt-0",
        !collapsed &&
          sidebarAreaPart(
            look,
            // The frame's top edge runs through the name.
            look === "flat"
              ? "before:top-3 before:rounded-t-lg before:border-t"
              : "before:top-0 before:rounded-t-lg",
          ),
      )}
    >
      <DropLine side={props.dropSide} />
      {props.renaming ? (
        <div className="flex h-6 items-center bg-sidebar px-2">
          <FolderNameInput
            name={area.group.name}
            onCommit={(name) => props.onCommitRename(area.id, name)}
            onCancel={props.onCancelRename}
          />
        </div>
      ) : (
        <button
          type="button"
          ref={(row) => (row === null ? undefined : props.revealOpenThread?.(row))}
          data-sidebar-row={rowId}
          aria-expanded={!collapsed}
          aria-current={props.openThreadOutline !== undefined || undefined}
          aria-label={area.name}
          onClick={() => props.onToggle(area.id)}
          onContextMenu={(event: MouseEvent) => {
            if (!onContextMenu) return;
            event.preventDefault();
            onContextMenu(area.id, { x: event.clientX, y: event.clientY });
          }}
          {...reorderProps(area.id, props.reorder)}
          className={cn(
            "flex h-6 w-full scroll-my-12 cursor-pointer items-center justify-center gap-2 rounded-md px-2 text-xs font-medium text-sidebar-muted-foreground outline-none hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            activeThreadBorder(props.openThreadOutline),
          )}
        >
          {collapsed ? rule : null}
          {/* The count wraps out of sight before the name loses a letter. */}
          <span className="flex h-6 min-w-0 flex-wrap items-center justify-center gap-x-2 overflow-hidden leading-6">
            <span
              className={cn(
                "flex max-w-full min-w-0 items-center gap-1.5 px-1",
                // Interrupts the frame.
                !collapsed && look === "flat" && "bg-sidebar",
              )}
            >
              <span className="min-w-0 truncate">{area.name}</span>
              {urgent && !fields.need ? <NeedDot /> : null}
              <ChevronDownIcon
                aria-hidden
                className={cn("size-3 shrink-0", collapsed && "-rotate-90")}
              />
            </span>
            {/* The question below already says that something needs the user. */}
            {collapsed && fields.summary && part && !(urgent && fields.need) ? (
              <span className={cn("shrink-0", SUMMARY_CLASS_NAME[part.tone])}>{part.text}</span>
            ) : null}
          </span>
          {collapsed ? rule : null}
        </button>
      )}
      {onContextMenu && !props.renaming ? (
        <span className="absolute end-1 top-0 flex h-6 items-center bg-sidebar opacity-0 focus-within:opacity-100 group-hover/folder:opacity-100 pointer-coarse:opacity-100">
          <Button
            data-sidebar-action-for={rowId}
            size="icon-micro"
            variant="ghost-muted"
            aria-label={`${area.name} folder actions`}
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              onContextMenu(area.id, { x: rect.left, y: rect.bottom });
            }}
          >
            <EllipsisIcon aria-hidden />
          </Button>
        </span>
      ) : null}
      {urgent && fields.need ? (
        <SidebarNeedLine
          need={urgent.need}
          onOpen={() => props.onOpenNeed(urgent.of)}
          className="mx-auto px-2 pb-1"
        />
      ) : null}
    </li>
  );
});

/** Closes the frame or background of an open group. */
export function SidebarAreaEnd({ look }: { look: SidebarLook }) {
  return (
    <li
      aria-hidden
      className={cn(
        "pointer-events-none -mx-1 -mt-px mb-2 h-2 list-none rounded-b-lg",
        look === "flat"
          ? "border-x border-b border-sidebar-foreground/15"
          : "bg-sidebar-foreground/4",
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
  onReveal,
}: {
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
        hidden[side] === 0 ? null : (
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
