import { Layers } from "lucide-react";
import { useRef, useState, type RefObject } from "react";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { cn } from "../../lib/utils";
import { observeSideAreaComposerClearance } from "../sideAreaComposerClearance";
import { Button } from "../ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  DEFAULT_MINIMIZED_TILE_STACK_CORNER,
  MinimizedTileStackCorner,
  clampDragOffset,
  cornerAfterArrowKey,
  cornerSides,
  hasDragStarted,
  nearestCorner,
} from "./minimizedTileStackPosition";

const CORNER_STORAGE_KEY = "weave:minimized-tile-stack-corner";
const MOVE_KEYS = new Set(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]);

interface Drag {
  readonly pointerId: number;
  readonly x: number;
  readonly y: number;
  readonly start: DOMRect;
  readonly container: DOMRect;
  offset: { x: number; y: number } | null;
}

interface MinimizedTiles {
  readonly groups: ReadonlyArray<{ readonly id: string; readonly title: string }>;
  readonly onRestore: (groupId: string | null) => void;
  readonly buttonRef: RefObject<HTMLButtonElement | null>;
}

function RestoreItems({ groups, onRestore }: Omit<MinimizedTiles, "buttonRef">) {
  return (
    <>
      <MenuGroup>
        <MenuGroupLabel>Minimized tiles</MenuGroupLabel>
        {groups.map((group) => (
          <MenuItem key={group.id} onClick={() => onRestore(group.id)}>
            <span className="max-w-56 truncate">Restore tile: {group.title}</span>
          </MenuItem>
        ))}
      </MenuGroup>
      {groups.length > 1 && (
        <>
          <MenuSeparator />
          <MenuItem onClick={() => onRestore(null)}>Restore all tiles</MenuItem>
        </>
      )}
    </>
  );
}

/** The minimized tiles as a button in a bar, where web pages would cover one above the tiles. */
export function MinimizedTilesBarButton({ groups, onRestore, buttonRef }: MinimizedTiles) {
  return (
    <Menu>
      <Tooltip>
        <TooltipTrigger
          render={
            <MenuTrigger
              render={
                <Button
                  size="xs"
                  variant="ghost"
                  ref={buttonRef}
                  data-minimized-tiles
                  aria-label={`Minimized tiles (${groups.length})`}
                />
              }
            />
          }
        >
          <Layers />
          <span aria-hidden="true">{groups.length}</span>
        </TooltipTrigger>
        <TooltipPopup side="bottom">Minimized tiles</TooltipPopup>
      </Tooltip>
      <MenuPopup side="bottom" align="end">
        <RestoreItems groups={groups} onRestore={onRestore} />
      </MenuPopup>
    </Menu>
  );
}

export function MinimizedTileStack({ groups, onRestore, buttonRef }: MinimizedTiles) {
  const [corner, setCorner] = useLocalStorage(
    CORNER_STORAGE_KEY,
    DEFAULT_MINIMIZED_TILE_STACK_CORNER,
    MinimizedTileStackCorner,
  );
  const { vertical, horizontal } = cornerSides(corner);
  const panelRef = useRef<HTMLDivElement>(null);
  const handleRef = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const draggedSincePress = useRef(false);
  const [measureClearance] = useState(() => (node: HTMLDivElement | null) => {
    panelRef.current = node;
    return node ? observeSideAreaComposerClearance(node) : undefined;
  });
  const endDrag = () => {
    drag.current = null;
    if (handleRef.current) handleRef.current.style.transform = "";
  };

  return (
    <div
      ref={measureClearance}
      data-minimized-tile-stack
      className={cn(
        "pointer-events-none absolute inset-y-0 z-[55] flex",
        horizontal === "right" ? "right-3" : "left-3",
        vertical === "bottom" ? "items-end" : "items-start pt-3",
      )}
    >
      <div
        ref={handleRef}
        className={cn(
          "minimized-tile-button",
          vertical === "bottom" && "mb-[max(0.75rem,var(--side-area-composer-clearance,0px))]",
        )}
      >
        <Menu>
          <Tooltip>
            <TooltipTrigger
              render={
                <MenuTrigger
                  aria-keyshortcuts="Shift+ArrowUp Shift+ArrowDown Shift+ArrowLeft Shift+ArrowRight"
                  onPointerDown={(event) => {
                    draggedSincePress.current = false;
                    if (event.button !== 0) return;
                    // The menu opens on click instead, so a press can still become a drag.
                    event.preventBaseUIHandler();
                    const container = panelRef.current?.offsetParent;
                    if (!handleRef.current || !container) return;
                    event.currentTarget.setPointerCapture(event.pointerId);
                    drag.current = {
                      pointerId: event.pointerId,
                      x: event.clientX,
                      y: event.clientY,
                      start: handleRef.current.getBoundingClientRect(),
                      container: container.getBoundingClientRect(),
                      offset: null,
                    };
                  }}
                  onMouseDown={(event) => {
                    if (event.button === 0) event.preventBaseUIHandler();
                  }}
                  onPointerMove={(event) => {
                    const current = drag.current;
                    if (!current || current.pointerId !== event.pointerId || !handleRef.current)
                      return;
                    const offset = { x: event.clientX - current.x, y: event.clientY - current.y };
                    if (!current.offset && !hasDragStarted(offset)) return;
                    current.offset = clampDragOffset(offset, current.start, current.container);
                    handleRef.current.style.transform = `translate(${current.offset.x}px, ${current.offset.y}px)`;
                  }}
                  onPointerUp={(event) => {
                    const current = drag.current;
                    if (!current || current.pointerId !== event.pointerId) return;
                    endDrag();
                    if (!current.offset) return;
                    draggedSincePress.current = true;
                    setCorner(
                      nearestCorner(
                        {
                          x: current.start.left + current.start.width / 2 + current.offset.x,
                          y: current.start.top + current.start.height / 2 + current.offset.y,
                        },
                        current.container,
                      ),
                    );
                  }}
                  onPointerCancel={endDrag}
                  onLostPointerCapture={(event) => {
                    if (drag.current?.pointerId === event.pointerId) endDrag();
                  }}
                  onClick={(event) => {
                    if (!draggedSincePress.current) return;
                    draggedSincePress.current = false;
                    event.preventBaseUIHandler();
                  }}
                  onKeyDown={(event) => {
                    draggedSincePress.current = false;
                    if (
                      !event.shiftKey ||
                      event.altKey ||
                      event.ctrlKey ||
                      event.metaKey ||
                      !MOVE_KEYS.has(event.key)
                    )
                      return;
                    event.preventDefault();
                    event.preventBaseUIHandler();
                    setCorner(cornerAfterArrowKey(corner, event.key));
                  }}
                  render={
                    <Button
                      size="sm"
                      variant="outline"
                      className="pointer-events-auto touch-none"
                      ref={buttonRef}
                      data-minimized-tiles
                      aria-label={`Minimized tiles (${groups.length})`}
                    />
                  }
                />
              }
            >
              <Layers />
              <span aria-hidden="true">{groups.length}</span>
            </TooltipTrigger>
            <TooltipPopup side={horizontal === "right" ? "left" : "right"}>
              Minimized tiles · drag or Shift+Arrow to move
            </TooltipPopup>
          </Tooltip>
          <MenuPopup
            side={vertical === "bottom" ? "top" : "bottom"}
            align={horizontal === "right" ? "end" : "start"}
          >
            <RestoreItems groups={groups} onRestore={onRestore} />
          </MenuPopup>
        </Menu>
      </div>
    </div>
  );
}
