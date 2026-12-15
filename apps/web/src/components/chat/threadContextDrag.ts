import type { EnvironmentId } from "@weave/contracts";
import { type RefObject, useEffect, useEffectEvent, useSyncExternalStore } from "react";

import type { ThreadContextDropRef } from "./threadContextDrop.logic";

export const THREAD_CONTEXT_DROP_EVENT = "weave-thread-context-drop";

export function useThreadContextDrop(
  targetRef: RefObject<EventTarget | null>,
  environmentId: EnvironmentId,
  targetKey: string,
  onDrop: (refs: ReadonlyArray<ThreadContextDropRef>, isActive: () => boolean) => void,
) {
  const handleDrop = useEffectEvent(onDrop);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- subscribes the target element to thread-context drop events and marks old drops inactive
  useEffect(() => {
    const target = targetRef.current;
    if (!target) return;
    const listening = { active: true };
    const listener = (event: Event) =>
      handleDrop(
        (event as CustomEvent<ReadonlyArray<ThreadContextDropRef>>).detail,
        () => listening.active,
      );
    target.addEventListener(THREAD_CONTEXT_DROP_EVENT, listener);
    return () => {
      listening.active = false;
      target.removeEventListener(THREAD_CONTEXT_DROP_EVENT, listener);
    };
  }, [
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- A new environment or target ends the previous listener, so isActive reports false to drops still in flight for it.
    environmentId,
    targetKey,
    targetRef,
  ]);
}

const DROP_TARGET_ATTRIBUTE = "data-thread-context-drop";
const DROP_OVER_ATTRIBUTE = "data-thread-context-over";

export interface ThreadContextDragGhost {
  readonly x: number;
  readonly y: number;
  readonly title: string;
  readonly count: number;
}

let ghost: ThreadContextDragGhost | null = null;
const listeners = new Set<() => void>();

function setGhost(next: ThreadContextDragGhost | null) {
  if (ghost === next) return;
  ghost = next;
  for (const listener of listeners) listener();
}

export function useThreadContextDragGhost(): ThreadContextDragGhost | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => ghost,
    () => null,
  );
}

let overTarget: HTMLElement | null = null;
let overTileTarget: HTMLElement | null = null;

function findDropTarget(point: { x: number; y: number }): HTMLElement | null {
  return (
    document
      .elementFromPoint(point.x, point.y)
      ?.closest<HTMLElement>(`[${DROP_TARGET_ATTRIBUTE}]`) ?? null
  );
}

/** A composer under the pointer takes the drop as a citation before the tiles around it. */
function findTileDropTarget(point: { x: number; y: number }): HTMLElement | null {
  const element = document.elementFromPoint(point.x, point.y);
  if (!element || element.closest(`[${DROP_TARGET_ATTRIBUTE}]`)) return null;
  return element.closest<HTMLElement>(`[${TILE_DROP_TARGET_ATTRIBUTE}]`);
}

function hoverTile(target: HTMLElement | null, drag: ThreadTileDrag | null) {
  if (overTileTarget !== target)
    overTileTarget?.dispatchEvent(new CustomEvent(THREAD_TILE_DRAG_EVENT, { detail: null }));
  overTileTarget = target;
  target?.dispatchEvent(new CustomEvent(THREAD_TILE_DRAG_EVENT, { detail: drag }));
}

/**
 * Follows a thread drag: highlights the composer under `point`, or else lets the tile workspace
 * there preview where the threads would open. Sources that cannot open threads omit `threads`.
 */
export function moveThreadContextDrag(
  point: { x: number; y: number },
  label: { title: string; count: number },
  threads: ReadonlyArray<ThreadContextDropRef> = [],
) {
  const target = findDropTarget(point);
  if (target !== overTarget) {
    overTarget?.removeAttribute(DROP_OVER_ATTRIBUTE);
    target?.setAttribute(DROP_OVER_ATTRIBUTE, "true");
    overTarget = target;
  }
  const tile = threads.length === 0 ? null : findTileDropTarget(point);
  hoverTile(tile, tile === null ? null : { x: point.x, y: point.y, threads });
  setGhost({ x: point.x, y: point.y, ...label });
}

export function endThreadContextDrag() {
  overTarget?.removeAttribute(DROP_OVER_ATTRIBUTE);
  overTarget = null;
  hoverTile(null, null);
  setGhost(null);
}

/** Drops threads into the composer under `point` as citations, or opens them in its tiles. */
export function dropThreadContext(
  point: { x: number; y: number },
  threads: ReadonlyArray<ThreadContextDropRef>,
): boolean {
  if (threads.length === 0) return false;
  const target = findDropTarget(point);
  if (target) {
    target.dispatchEvent(new CustomEvent(THREAD_CONTEXT_DROP_EVENT, { detail: threads }));
    return true;
  }
  const tile = findTileDropTarget(point);
  if (!tile) return false;
  tile.dispatchEvent(
    new CustomEvent(THREAD_TILE_DROP_EVENT, { detail: { x: point.x, y: point.y, threads } }),
  );
  return true;
}

export const THREAD_TILE_DRAG_EVENT = "weave-thread-tile-drag";
export const THREAD_TILE_DROP_EVENT = "weave-thread-tile-drop";
const TILE_DROP_TARGET_ATTRIBUTE = "data-thread-tile-drop";

/** Threads dragged over a tile workspace, at a viewport point. */
export interface ThreadTileDrag {
  readonly x: number;
  readonly y: number;
  readonly threads: ReadonlyArray<ThreadContextDropRef>;
}

/** Marks a tile workspace that opens dragged threads as tiles or tabs. */
export function threadTileDropTargetProps() {
  return { [TILE_DROP_TARGET_ATTRIBUTE]: "true" } as const;
}

/**
 * Subscribes `targetRef` to thread drags: `onOver` follows the pointer and gets null when it
 * leaves or the drag ends, and `onDrop` receives the release.
 */
export function useThreadTileDrop(
  targetRef: RefObject<EventTarget | null>,
  handlers: {
    readonly onOver: (drag: ThreadTileDrag | null) => void;
    readonly onDrop: (drag: ThreadTileDrag) => void;
  },
) {
  const onOver = useEffectEvent(handlers.onOver);
  const onDrop = useEffectEvent(handlers.onDrop);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- subscribes the workspace element to thread drags dispatched by the document-owned pointer sensor
  useEffect(() => {
    const target = targetRef.current;
    if (!target) return;
    const over = (event: Event) => onOver((event as CustomEvent<ThreadTileDrag | null>).detail);
    const drop = (event: Event) => onDrop((event as CustomEvent<ThreadTileDrag>).detail);
    target.addEventListener(THREAD_TILE_DRAG_EVENT, over);
    target.addEventListener(THREAD_TILE_DROP_EVENT, drop);
    return () => {
      target.removeEventListener(THREAD_TILE_DRAG_EVENT, over);
      target.removeEventListener(THREAD_TILE_DROP_EVENT, drop);
    };
  }, [targetRef]);
}

export function threadContextDropTargetProps() {
  return { [DROP_TARGET_ATTRIBUTE]: "true" } as const;
}
