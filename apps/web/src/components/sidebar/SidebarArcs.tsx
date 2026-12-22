import { scopedThreadKey, scopeThreadRef } from "@weave/client-runtime/environment";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/models";
import { ArrowDownIcon, ArrowUpIcon, ChevronDownIcon } from "lucide-react";
import { type DragEvent, memo, type MouseEvent, type RefObject, useEffect, useState } from "react";

import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { useUiStateStore } from "../../uiStateStore";
import {
  hasUnseenCompletion,
  resolveSidebarRowStatus,
  resolveThreadLastVisitedAt,
} from "../Sidebar.logic";
import { ThreadGlyph } from "../ThreadGlyph";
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
  type SidebarNeedTone,
} from "./sidebarArcs.logic";
import { activeThreadBorder } from "./SidebarThreadRow";

type Thread = EnvironmentThreadShell;

export const SIDEBAR_NEED_CLASS_NAME: Record<SidebarNeedTone, string> = {
  approve: "text-warning-foreground",
  ask: "text-warning-foreground",
  limit: "text-warning-foreground",
  fail: "text-error-foreground",
};

const SUMMARY_CLASS_NAME: Record<SidebarArcSummaryPart["tone"], string> = {
  need: "font-medium text-warning-foreground",
  working: "text-info-foreground",
  finished: "text-success-foreground",
  quiet: "text-sidebar-muted-foreground",
};

/** Where a row sits on its arc's trail. */
export type SidebarTrail = "lead" | "lead-only" | "member" | "last";

const TRAIL = "pointer-events-none absolute start-4 z-10 w-px bg-sidebar-foreground/20";

/** The line that joins an arc's rows. It leaves the lead's icon, or the heading with no lead. */
export function SidebarArcTrail({ place }: { place: SidebarTrail }) {
  if (place === "lead-only") return null;
  if (place === "lead") {
    return <span aria-hidden className={cn(TRAIL, "top-7 -bottom-px")} />;
  }
  return (
    <>
      {place === "member" ? <span aria-hidden className={cn(TRAIL, "-top-px -bottom-px")} /> : null}
      <span
        aria-hidden
        className={cn(
          "pointer-events-none absolute start-4 -top-px z-10 h-[1.0625rem] w-2.5 rounded-es-md border-s border-b border-sidebar-foreground/20",
          place === "member" && "border-s-transparent",
        )}
      />
    </>
  );
}

/** What a thread needs, in one line. */
export function SidebarNeedLine({
  need,
  className,
}: {
  need: SidebarNeed;
  className?: string | undefined;
}) {
  return (
    <span
      className={cn(
        "flex min-w-0 items-baseline gap-1.5 text-xs leading-4",
        SIDEBAR_NEED_CLASS_NAME[need.tone],
        className,
      )}
    >
      <span className="min-w-0 truncate">{need.text}</span>
      {need.more > 0 ? <span className="shrink-0 tabular-nums">+{need.more}</span> : null}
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
const SYMBOLS_SHOWN = 5;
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
    <span className="pointer-events-none relative z-10 flex h-5 shrink-0 items-center gap-0.5">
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
              <ThreadGlyph
                threadId={thread.id}
                seed={thread.glyphSeed}
                working={state === "working"}
                decorative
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

function Summary({ parts }: { parts: readonly SidebarArcSummaryPart[] }) {
  return (
    <span className="block min-w-0 truncate text-xs leading-4">
      {parts.map((part, index) => (
        <span key={part.tone + part.text}>
          {index > 0 ? <span className="text-sidebar-muted-foreground"> · </span> : null}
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
  waitingCards: ReadonlySet<string>;
  openThreadOutline?: "green" | "yellow" | undefined;
  revealOpenThread?: ((row: HTMLElement) => (() => void) | undefined) | undefined;
  onToggle: (id: string) => void;
  reorder: SidebarArcReorder | null;
  dropSide: "before" | "after" | null;
}

/**
 * An arc's name over one line saying how its work is going. A closed arc also says what its most
 * urgent thread needs. Its symbols stand in for rows that
 * are not showing, whether it is closed or its threads are listed under other headings.
 */
export const SidebarArcHeading = memo(function SidebarArcHeading(
  props: HeadingProps & {
    arc: SidebarArc<Thread>;
    compact: boolean;
    onOpenThread: (thread: Thread) => void;
    onContextMenu: (arc: SidebarArc<Thread>, position: { x: number; y: number }) => void;
  },
) {
  const { arc, collapsed, compact, onOpenThread } = props;
  const facts = useNeeds(arc.threads, props.waitingCards);
  const others = useNeeds(arc.elsewhere, props.waitingCards);
  const parts = sidebarArcSummary({
    ...facts,
    goals: arc.goals,
    paused: arc.group.status === "paused",
  });
  const { leadElsewhere } = arc;
  // No rows of its own: every thread it has shows under another heading.
  const held = arc.threads.length === 0;
  const holdsOpenThread = props.openThreadOutline !== undefined;
  const urgent = collapsed && !held ? facts.urgent : null;
  const symbols =
    held || collapsed
      ? orderArcSymbols([...facts.symbols, ...others.symbols], arc.lead ?? leadElsewhere)
      : [];
  return (
    <li
      data-testid="sidebar-arc-heading"
      data-sidebar-needs={urgent ? "" : undefined}
      className={cn("relative list-none first:mt-0", held || compact ? "mt-0.5" : "mt-2.5")}
      {...reorderProps(arc.id, props.reorder)}
    >
      <DropLine side={props.dropSide} />
      <div
        className={cn(
          "group/arc relative flex items-start gap-1.5 rounded-md py-1 px-2 hover:bg-sidebar-row-hover",
          holdsOpenThread && "bg-sidebar-row-active",
          activeThreadBorder(props.openThreadOutline),
        )}
      >
        <span className="flex h-5 w-4.5 shrink-0 items-center justify-center">
          {held ? (
            <span aria-hidden className="size-1 rounded-full bg-sidebar-foreground/40" />
          ) : (
            <ChevronDownIcon
              aria-hidden
              className={cn(
                "size-3.5 text-sidebar-muted-foreground transition-transform motion-reduce:transition-none group-hover/arc:text-sidebar-foreground",
                collapsed && "-rotate-90",
              )}
            />
          )}
        </span>
        <div className="min-w-0 flex-1">
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  ref={(row) => (row === null ? undefined : props.revealOpenThread?.(row))}
                  data-sidebar-row={`group:${arc.id}`}
                  {...(held ? {} : { "aria-expanded": !collapsed })}
                  aria-current={holdsOpenThread || undefined}
                  onClick={() => {
                    if (!held) props.onToggle(arc.id);
                    else if (leadElsewhere) onOpenThread(leadElsewhere);
                  }}
                  onContextMenu={(event: MouseEvent) => {
                    event.preventDefault();
                    props.onContextMenu(arc, { x: event.clientX, y: event.clientY });
                  }}
                  // The whole heading is the target; its symbols sit above it.
                  className="flex w-full cursor-pointer text-start outline-none after:absolute after:inset-0 after:rounded-md focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring"
                />
              }
            >
              <span
                className={cn(
                  "min-w-0 flex-1 truncate text-sm leading-5",
                  held
                    ? "text-sidebar-foreground/80"
                    : "font-semibold tracking-tight text-sidebar-foreground",
                )}
              >
                {arc.group.name}
              </span>
            </TooltipTrigger>
            <TooltipPopup side="right" align="start" className="max-w-72">
              <p className="font-medium">{arc.group.name}</p>
              {parts.length > 0 ? <p>{parts.map(({ text }) => text).join(" · ")}</p> : null}
              {leadElsewhere ? (
                <p className="text-muted-foreground">
                  Led by {leadElsewhere.title}, listed elsewhere{held ? ". Click to open it." : ""}
                </p>
              ) : null}
              {arc.elsewhere.length > (leadElsewhere ? 1 : 0) ? (
                <p className="text-muted-foreground">
                  {arc.elsewhere.length - (leadElsewhere ? 1 : 0)} more of its threads show under
                  other headings
                </p>
              ) : null}
            </TooltipPopup>
          </Tooltip>
          {held || compact ? null : symbols.length > 0 ? (
            <div className="-ms-0.5 flex min-w-0 items-center gap-2">
              <ArcSymbols symbols={symbols} shown={SYMBOLS_SHOWN} onOpenThread={onOpenThread} />
              <Summary parts={parts} />
            </div>
          ) : parts.length > 0 ? (
            <Summary parts={parts} />
          ) : null}
          {urgent && !compact ? <SidebarNeedLine need={urgent.need} className="mt-0.5" /> : null}
        </div>
        {(held || compact) && symbols.length > 0 ? (
          <ArcSymbols symbols={symbols} shown={SYMBOLS_SHOWN_NARROW} onOpenThread={onOpenThread} />
        ) : compact && parts[0] ? (
          <span className={cn("shrink-0 text-xs leading-5", SUMMARY_CLASS_NAME[parts[0].tone])}>
            {parts[0].text}
          </span>
        ) : null}
      </div>
    </li>
  );
});

/** A plain group over its arcs: a quiet label on a rule, so the level costs no indentation. */
export const SidebarAreaHeading = memo(function SidebarAreaHeading(
  props: HeadingProps & { area: SidebarArcArea<Thread> },
) {
  const { area, collapsed } = props;
  const threads = [...area.arcs.flatMap((arc) => arc.threads), ...area.threads];
  const facts = useNeeds(threads, props.waitingCards);
  const [part] = sidebarArcSummary({
    ...facts,
    goals: { done: 0, total: 0 },
    paused: false,
  });
  return (
    <li
      data-testid="sidebar-area-heading"
      data-sidebar-needs={collapsed && facts.urgent ? "" : undefined}
      className="relative mt-3 list-none first:mt-0"
    >
      <DropLine side={props.dropSide} />
      <button
        type="button"
        ref={(row) => (row === null ? undefined : props.revealOpenThread?.(row))}
        data-sidebar-row={`group:${area.id}`}
        aria-expanded={!collapsed}
        aria-current={props.openThreadOutline !== undefined || undefined}
        aria-label={area.group.name}
        onClick={() => props.onToggle(area.id)}
        {...reorderProps(area.id, props.reorder)}
        className={cn(
          "flex h-6 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-xs font-medium text-sidebar-muted-foreground outline-none hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          activeThreadBorder(props.openThreadOutline),
        )}
      >
        <span className="min-w-0 truncate">{area.group.name}</span>
        <span aria-hidden className="h-px min-w-3 flex-1 bg-sidebar-border" />
        {collapsed && part ? (
          <span className={cn("shrink-0", SUMMARY_CLASS_NAME[part.tone])}>{part.text}</span>
        ) : null}
        <ChevronDownIcon aria-hidden className={cn("size-3 shrink-0", collapsed && "-rotate-90")} />
      </button>
    </li>
  );
});

/**
 * Counts the rows that need the user above and below what the list shows, and goes to the nearest.
 * It reads the rows' own marks, so it covers whatever the view puts a need on.
 */
export function SidebarHiddenNeeds({ listRef }: { listRef: RefObject<HTMLElement | null> }) {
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
    const rows = hiddenNeeds(list, viewport)[side];
    (side === "above" ? rows.at(-1) : rows[0])?.scrollIntoView({ block: "center" });
  };
  return (
    <>
      {(["above", "below"] as const).map((side) =>
        hidden[side] === 0 ? null : (
          <div
            key={side}
            className={cn(
              "pointer-events-none sticky z-30 flex h-0 justify-center",
              side === "above" ? "top-1 order-first items-start" : "bottom-1 order-last items-end",
            )}
          >
            <button
              type="button"
              onClick={() => reveal(side)}
              className="pointer-events-auto flex h-6 cursor-pointer items-center gap-1 rounded-full border border-warning/40 bg-popover px-2.5 text-xs font-medium text-warning-foreground shadow-md outline-none hover:border-warning focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              {side === "above" ? (
                <ArrowUpIcon aria-hidden className="size-3" />
              ) : (
                <ArrowDownIcon aria-hidden className="size-3" />
              )}
              {hidden[side]} {hidden[side] === 1 ? "needs" : "need"} you
            </button>
          </div>
        ),
      )}
    </>
  );
}

function hiddenNeeds(list: HTMLElement, viewport: HTMLElement) {
  const view = viewport.getBoundingClientRect();
  const above: HTMLElement[] = [];
  const below: HTMLElement[] = [];
  for (const row of list.querySelectorAll<HTMLElement>("[data-sidebar-needs]")) {
    const box = row.getBoundingClientRect();
    const middle = box.top + box.height / 2;
    if (middle < view.top) above.push(row);
    else if (middle > view.bottom) below.push(row);
  }
  return { above, below };
}
