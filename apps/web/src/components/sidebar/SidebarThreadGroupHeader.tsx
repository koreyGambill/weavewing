import { Link } from "@tanstack/react-router";
import type { Group } from "@weave/contracts";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/models";
import { scopedThreadKey, scopeThreadRef } from "@weave/client-runtime/environment";
import { ChevronDownIcon, EllipsisIcon, PauseIcon, TargetIcon } from "lucide-react";
import {
  memo,
  useRef,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";

import { cn } from "~/lib/utils";
import { useUiStateStore } from "../../uiStateStore";
import { resolveSidebarFolderDot, resolveThreadLastVisitedAt } from "../Sidebar.logic";
import type { goalStatus } from "../initiative/goals";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import type { SidebarDropVerb } from "../Sidebar.logic";
import type {
  SidebarGroupDropTarget,
  SidebarGroupHitRow,
  SidebarShelfHit,
} from "./sidebarThreadGroups.logic";
import { ThreadLabelDot } from "./threadLabelAccent";
import { MAX_SIDEBAR_THREAD_GROUP_NAME_LENGTH } from "./sidebarThreadGroups.logic";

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

function GroupNameInput(props: {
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
      aria-label="Group name"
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

/**
 * A user group, Ungrouped when `groupId` is null, or a Group by section when no menu is given.
 * It reads like a shelf header with a count; a closed group keeps a status dot so a hidden
 * thread that needs you still shows.
 */
export const SidebarThreadGroupHeader = memo(function SidebarThreadGroupHeader(props: {
  groupId: string | null;
  name: string;
  labelAccent?: boolean;
  count: number;
  nested?: boolean;
  navigationRowId?: string;
  navigationParent?: string;
  initiativeStatus?: string | null;
  initiative?: Group;
  initiativeNeedsUser?: boolean;
  initiativeMembers?: readonly EnvironmentThreadShell[];
  spanningProjects?: number;
  collapsed: boolean;
  renaming: boolean;
  hiddenThreads: readonly EnvironmentThreadShell[];
  onToggle: (groupId: string | null) => void;
  onContextMenu?: (groupId: string | null, position: { x: number; y: number }) => void;
  onCommitRename?: (groupId: string | null, name: string) => void;
  onCancelRename?: () => void;
}) {
  const { groupId, collapsed, hiddenThreads } = props;
  const InitiativeIcon = props.initiativeStatus === "paused" ? PauseIcon : TargetIcon;
  const rowId = props.navigationRowId ?? sidebarThreadGroupRowId(groupId);
  const localLastVisitedAtById = useUiStateStore((state) => state.threadLastVisitedAtById);
  const dot = props.initiativeNeedsUser
    ? "attention"
    : collapsed
      ? resolveSidebarFolderDot(
          (props.initiativeMembers ?? hiddenThreads).map((thread) => ({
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
  const { onContextMenu } = props;
  const openMenu =
    onContextMenu === undefined
      ? undefined
      : (position: { x: number; y: number }) => onContextMenu(groupId, position);
  return (
    <li
      data-sidebar-group-header={groupId ?? ""}
      data-testid="sidebar-thread-group"
      className={cn(
        "group/thread-group relative mt-2 list-none first:mt-0 @max-[15rem]/thread-list:mt-1 @max-[15rem]/thread-list:first:mt-0",
        props.nested && "ms-4",
      )}
    >
      {props.renaming ? (
        <div className="flex h-8 items-center px-2 @max-[15rem]/thread-list:h-7">
          <GroupNameInput
            name={props.name}
            onCommit={(name) => props.onCommitRename?.(groupId, name)}
            onCancel={() => props.onCancelRename?.()}
          />
        </div>
      ) : (
        <button
          type="button"
          data-sidebar-row={rowId}
          data-sidebar-parent={props.navigationParent}
          aria-expanded={!collapsed}
          onClick={() => props.onToggle(groupId)}
          onContextMenu={
            openMenu === undefined
              ? undefined
              : (event) => {
                  event.preventDefault();
                  openMenu({ x: event.clientX, y: event.clientY });
                }
          }
          className="flex h-8 w-full cursor-pointer @max-[15rem]/thread-list:h-7 items-center gap-2 rounded-md px-(--sidebar-row-content-inset) text-left text-sm font-semibold text-sidebar-foreground/80 outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
        >
          <ChevronDownIcon
            aria-hidden
            className={cn("size-3 shrink-0 transition-transform", collapsed && "-rotate-90")}
          />
          {props.labelAccent ? <ThreadLabelDot label={props.name} /> : null}
          {props.initiativeStatus ? (
            <InitiativeIcon
              aria-label={`Initiative ${props.initiativeStatus}`}
              className="size-3 shrink-0 text-sidebar-muted-foreground"
            />
          ) : null}
          <span
            className={cn(
              "min-w-0 flex-1 truncate",
              groupId === null && "text-sidebar-muted-foreground",
              props.initiative &&
                "group-hover/thread-group:me-6 group-focus-within/thread-group:me-6",
            )}
          >
            {props.name}
          </span>
          {props.spanningProjects ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <span className="shrink-0 text-xs text-sidebar-muted-foreground @max-[12rem]/thread-list:hidden" />
                }
              >
                +{props.spanningProjects}
              </TooltipTrigger>
              <TooltipPopup>Also in {props.spanningProjects} other projects</TooltipPopup>
            </Tooltip>
          ) : null}
          {dot ? (
            <span className={cn("size-1.5 shrink-0 rounded-full", GROUP_DOT_CLASS_NAME[dot])}>
              <span className="sr-only">{GROUP_DOT_LABEL[dot]}</span>
            </span>
          ) : null}
          {/* The count yields its place to the menu button on hover, so the chevron never moves. */}
          <span
            className={cn(
              "w-6 shrink-0 text-right tabular-nums text-sidebar-muted-foreground group-hover/thread-group:invisible [:where([class~='group/thread-group']):has([data-sidebar-action-for]:focus)_&]:invisible pointer-coarse:invisible",
              props.initiative && "@max-[12rem]/thread-list:hidden",
            )}
          >
            {props.count}
          </span>
        </button>
      )}
      {props.initiative && !props.renaming ? (
        <span className="absolute inset-y-0 right-8 flex items-center opacity-0 focus-within:opacity-100 group-hover/thread-group:opacity-100 pointer-coarse:opacity-100">
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={`Open initiative ${props.initiative.name}`}
            render={
              <Link
                to="/initiatives/$groupId"
                params={{ groupId: props.initiative.id }}
                search={{ initiativeEnvironment: props.initiative.homeProject.environmentId }}
              />
            }
          >
            <TargetIcon aria-hidden />
          </Button>
        </span>
      ) : null}
      {openMenu !== undefined && !props.renaming ? (
        <span className="absolute inset-y-0 right-1 flex items-center opacity-0 focus-within:opacity-100 group-hover/thread-group:opacity-100 pointer-coarse:opacity-100">
          <Button
            data-sidebar-action-for={rowId}
            size="icon-xs"
            variant="ghost-muted"
            aria-label={`${props.name} group actions`}
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              openMenu({ x: rect.left, y: rect.bottom });
            }}
          >
            <EllipsisIcon aria-hidden />
          </Button>
        </span>
      ) : null}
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
}

export interface SidebarShelfDrop extends SidebarShelfHit {
  readonly verb: SidebarDropVerb | null;
}

export interface SidebarGroupDropState {
  readonly top: number;
  readonly target: SidebarGroupDropTarget;
}

/** Holds the live drop target outside React state, so a drag re-renders only the indicator. */
export function createSidebarGroupDropStore() {
  let current: SidebarGroupDropState | null = null;
  let shelf: SidebarShelfDrop | null = null;
  let geometry: SidebarGroupGeometry | null = null;
  let pointerY: number | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => current,
    set(next: SidebarGroupDropState | null) {
      if (
        next === current ||
        (next !== null &&
          current !== null &&
          next.top === current.top &&
          next.target.groupId === current.target.groupId &&
          next.target.beforeKey === current.target.beforeKey)
      ) {
        return;
      }
      current = next;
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
    setGeometry(next: SidebarGroupGeometry | null) {
      geometry = next;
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
  return (
    <li
      aria-hidden
      data-testid="sidebar-group-drop-indicator"
      className="pointer-events-none absolute inset-x-1 z-10 h-0.5 -translate-y-1/2 list-none rounded-full bg-primary"
      style={{ top: drop.top }}
    />
  );
}

const GOAL_DOT: Partial<Record<ReturnType<typeof goalStatus>["kind"], string>> = {
  "on you": "bg-warning",
  blocked: "bg-warning",
  failed: "bg-error",
  working: "bg-info",
  active: "bg-info",
  "all finished": "bg-muted-foreground",
  unknown: "bg-muted-foreground/40",
  done: "bg-muted-foreground",
  dropped: "bg-muted-foreground",
};

export function SidebarGoalRow(props: {
  name: string;
  status: ReturnType<typeof goalStatus>["kind"];
  count: number;
}) {
  return (
    <li
      data-testid="sidebar-goal"
      className="ms-6 flex items-center gap-2 px-2 py-1 text-xs text-muted-foreground @max-[12rem]/thread-list:ms-2"
    >
      <span
        className={cn(
          "size-1.5 shrink-0 rounded-full",
          GOAL_DOT[props.status] ?? "bg-muted-foreground",
        )}
      >
        <span className="sr-only">{props.status}</span>
      </span>
      <Tooltip>
        <TooltipTrigger render={<span className="min-w-0 flex-1 truncate" />}>
          {props.name}
        </TooltipTrigger>
        <TooltipPopup>{props.name}</TooltipPopup>
      </Tooltip>
      <span
        className="shrink-0 @max-[12rem]/thread-list:hidden"
        aria-label={`${props.count} helping threads`}
      >
        {props.count}
      </span>
    </li>
  );
}
