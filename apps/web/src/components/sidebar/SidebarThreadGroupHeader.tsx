import type { EnvironmentThreadShell } from "@weave/client-runtime/state/models";
import { scopedThreadKey, scopeThreadRef } from "@weave/client-runtime/environment";
import { ChevronDownIcon } from "lucide-react";
import { memo, useSyncExternalStore } from "react";

import { cn } from "~/lib/utils";
import { useUiStateStore } from "../../uiStateStore";
import { resolveSidebarFolderDot, resolveThreadLastVisitedAt } from "../Sidebar.logic";
import type { SidebarDropVerb } from "../Sidebar.logic";
import type { SidebarDropBlock, SidebarFiling, SidebarGroupChange } from "./sidebarArcs.logic";
import { useNeeds } from "./SidebarArcs";
import type { SidebarGroupHitRow, SidebarShelfHit } from "./sidebarThreadGroups.logic";
import { activeThreadBorder } from "./sidebarRowStyles";
import { ThreadLabelDot } from "./threadLabelAccent";

const GROUP_DOT_CLASS_NAME = {
  attention: "bg-warning",
  failed: "bg-error",
  unread: "bg-success",
  working: "bg-info",
} as const;

const GROUP_DOT_LABEL = {
  attention: ", needs you",
  failed: ", failed",
  unread: ", done",
  working: ", working",
} as const;

/** The group's sidebar tree row; its thread rows name it as their parent. */
export function sidebarThreadGroupRowId(groupId: string | null) {
  return groupId === null ? "group:ungrouped" : `group:${groupId}`;
}

/** Marks where a group's rows end, so a drop indicator can sit under its last row. */
export function SidebarThreadGroupEnd(props: { groupId: string | null }) {
  return (
    <li
      aria-hidden
      data-sidebar-group-end={props.groupId ?? ""}
      className="pointer-events-none h-0 list-none"
    />
  );
}

/**
 * A section of threads that share a computer, provider, model or label. A closed section keeps a
 * status dot so a hidden thread that needs you still shows.
 */
export const SidebarThreadGroupHeader = memo(function SidebarThreadGroupHeader(props: {
  groupId: string;
  className?: string | undefined;
  name: string;
  labelAccent?: boolean;
  count: number;
  navigationParent?: string | undefined;
  collapsed: boolean;
  hiddenThreads: readonly EnvironmentThreadShell[];
  waitingCards: ReadonlySet<string>;
  /** Set while the closed group hides the open thread, so the header carries its selection. */
  openThreadOutline?: "green" | "yellow" | undefined;
  revealOpenThread?: ((row: HTMLElement) => (() => void) | undefined) | undefined;
  onToggle: (groupId: string) => void;
}) {
  const { groupId, collapsed, hiddenThreads } = props;
  const holdsOpenThread = props.openThreadOutline !== undefined;
  const rowId = sidebarThreadGroupRowId(groupId);
  const localLastVisitedAtById = useUiStateStore((state) => state.threadLastVisitedAtById);
  // The rows' own reading of what needs the user, which also counts waiting cards.
  const { needKeys } = useNeeds(hiddenThreads, props.waitingCards);
  const statusDot = collapsed
    ? resolveSidebarFolderDot(
        hiddenThreads.map((thread) => ({
          ...thread,
          lastVisitedAt: resolveThreadLastVisitedAt(
            thread.lastVisitedAt,
            localLastVisitedAtById[
              scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))
            ],
          ),
        })),
      )
    : null;
  const dot = needKeys.length > 0 && statusDot !== "failed" ? "attention" : statusDot;
  return (
    <li
      data-sidebar-group-header={groupId}
      data-testid="sidebar-thread-group"
      data-sidebar-needs={needKeys.length > 0 ? JSON.stringify(needKeys) : undefined}
      className={cn(
        "relative mt-2 list-none first:mt-0 @max-[15rem]/thread-list:mt-1 @max-[15rem]/thread-list:first:mt-0",
        props.className,
      )}
    >
      <button
        type="button"
        ref={(row) => (row === null ? undefined : props.revealOpenThread?.(row))}
        data-sidebar-row={rowId}
        data-sidebar-parent={props.navigationParent}
        aria-expanded={!collapsed}
        aria-current={holdsOpenThread || undefined}
        data-workspace-focus-default={holdsOpenThread ? "" : undefined}
        onClick={() => props.onToggle(groupId)}
        className={cn(
          "flex h-8 w-full cursor-pointer @max-[15rem]/thread-list:h-7 items-center gap-2 rounded-md px-(--sidebar-row-content-inset) text-left text-sm font-semibold text-sidebar-foreground/80 outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70",
          holdsOpenThread &&
            "bg-sidebar-row-active text-sidebar-foreground hover:bg-sidebar-row-active",
          activeThreadBorder(props.openThreadOutline),
        )}
      >
        <ChevronDownIcon
          aria-hidden
          className={cn("size-3 shrink-0 transition-transform", collapsed && "-rotate-90")}
        />
        {props.labelAccent ? <ThreadLabelDot label={props.name} /> : null}
        <span className="min-w-0 flex-1 truncate">{props.name}</span>
        {holdsOpenThread ? <span className="sr-only">, holds the open thread</span> : null}
        {dot ? (
          <span className={cn("size-1.5 shrink-0 rounded-full", GROUP_DOT_CLASS_NAME[dot])}>
            <span className="sr-only">{GROUP_DOT_LABEL[dot]}</span>
          </span>
        ) : null}
        <span className="w-6 shrink-0 text-right tabular-nums text-sidebar-muted-foreground">
          {props.count}
        </span>
      </button>
    </li>
  );
});

/** Row positions measured once per drag, as offsets from the top of the thread list. */
export interface SidebarGroupGeometry {
  readonly rows: readonly SidebarGroupHitRow[];
  readonly pinnedRows: ReadonlyArray<{
    readonly key: string;
    readonly top: number;
    readonly bottom: number;
  }>;
  readonly settledTop: number | null;
  /** Where Pinned ends for a drop. */
  readonly activeTop: number;
}

export interface SidebarShelfDrop extends Omit<SidebarShelfHit, "section"> {
  readonly section: SidebarShelfHit["section"] | "active";
  readonly verb: SidebarDropVerb | null;
}

/** Part of the list a drop highlights, where it chooses a folder but not a place in it. */
interface SidebarDropRegion {
  readonly top: number;
  readonly height: number;
}

/** What a drag among arcs and folders can land beside or in, in list coordinates. */
export interface SidebarDropPlaces {
  readonly blocks: readonly SidebarDropBlock[];
  /** Each folder, and under null what lies outside them. */
  readonly regions: ReadonlyMap<string | null, readonly SidebarDropRegion[]>;
  readonly top: number;
  /** Where the shelves start. */
  readonly bottom: number;
}

/** Everything a drop writes, worked out while the mark that announces it is drawn. */
export interface SidebarDropPlan {
  readonly move: SidebarGroupChange | null;
  /** Saves the place, once the server has accepted the move. */
  readonly save: (() => void) | null;
}

export interface SidebarGroupDropState {
  readonly top: number;
  /** Whether the line lands in a folder that is in another. */
  readonly nested?: boolean | undefined;
  /** Set to highlight these instead of drawing a line at `top`. */
  readonly regions?: readonly SidebarDropRegion[] | undefined;
  readonly plan: SidebarDropPlan;
}

/** Holds the live drop target outside React state, so a drag re-renders only the indicator. */
export function createSidebarGroupDropStore() {
  let current: SidebarGroupDropState | null = null;
  let shelf: SidebarShelfDrop | null = null;
  let geometry: SidebarGroupGeometry | null = null;
  let places: SidebarDropPlaces | null = null;
  const filings = new Map<string | null, SidebarFiling | null>();
  let pointerY: number | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => current,
    set(next: SidebarGroupDropState | null) {
      const moved =
        next?.top !== current?.top ||
        next?.nested !== current?.nested ||
        next?.regions !== current?.regions;
      current = next;
      if (!moved) return;
      for (const listener of listeners) listener();
    },
    /** The Pinned or Settled drop under the pointer; only the held row and shelf header read it. */
    shelf: () => shelf,
    setShelf(next: SidebarShelfDrop | null) {
      if (next?.overId === shelf?.overId && next?.verb === shelf?.verb) return;
      shelf = next;
      for (const listener of listeners) listener();
    },
    /** The last pointer y of the current drag, so a scroll can recompute the drop. */
    pointerY: () => pointerY,
    setPointerY(next: number | null) {
      pointerY = next;
    },
    geometry: () => geometry,
    /** Null when rows moved, which makes every measurement stale. */
    setGeometry(next: SidebarGroupGeometry | null) {
      geometry = next;
      if (next !== null) return;
      places = null;
      filings.clear();
    },
    /** Where the dragged threads land for each folder, worked out once until something moves. */
    filing(folderId: string | null, plan: () => SidebarFiling | null) {
      const known = filings.get(folderId);
      if (known !== undefined) return known;
      const filing = plan();
      filings.set(folderId, filing);
      return filing;
    },
    /** Measured when a drag first needs it. */
    places: () => places,
    setPlaces(next: SidebarDropPlaces) {
      places = next;
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
export type SidebarGroupDropStore = ReturnType<typeof createSidebarGroupDropStore>;

export function SidebarGroupDropIndicator(props: { store: SidebarGroupDropStore }) {
  const drop = useSyncExternalStore(props.store.subscribe, props.store.get);
  if (drop === null) return null;
  if (drop.regions !== undefined) {
    return drop.regions.map(({ top, height }) => (
      <li
        key={top}
        aria-hidden
        data-testid="sidebar-group-drop-area"
        className="pointer-events-none absolute -inset-x-1 z-10 list-none rounded-lg bg-primary/6 ring-1 ring-primary/30 ring-inset"
        style={{ top, height }}
      />
    ));
  }
  return (
    <li
      aria-hidden
      data-testid="sidebar-group-drop-indicator"
      className={cn(
        "pointer-events-none absolute end-1 z-10 h-0.5 -translate-y-1/2 list-none rounded-full bg-primary",
        // Starts where the rows it lands among do.
        drop.nested ? "start-3" : "start-1",
      )}
      style={{ top: drop.top }}
    />
  );
}
