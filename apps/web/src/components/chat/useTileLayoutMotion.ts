import { useLayoutEffect, useRef, type RefObject } from "react";

import { usePanelAnimationSettings } from "../../panelAnimations";
import { getTileGroups, type ThreadTileLayout, type TileAction } from "../../threadTileLayout";

const tileElements = (root: HTMLElement) =>
  root.querySelectorAll<HTMLElement>(
    ":scope > [data-tile-group], :scope > [data-tile-content]:not([hidden])",
  );

const tileBounds = (stack: HTMLButtonElement | null) =>
  stack?.querySelector("svg")?.getBoundingClientRect();

const findTile = (root: HTMLElement | null, groupId: string) =>
  root?.querySelector<HTMLElement>(`[data-tile-group="${CSS.escape(groupId)}"]`);

export function useTileLayoutMotion(
  rootRef: RefObject<HTMLDivElement | null>,
  stackRef: RefObject<HTMLButtonElement | null>,
  layout: ThreadTileLayout,
  enabled: boolean,
  manipulating: boolean,
) {
  const { active, durationMs } = usePanelAnimationSettings();
  const canAnimate = enabled && active;
  const before = useRef<Map<HTMLElement, DOMRect> | null>(null);
  const animations = useRef(new Set<Animation>());
  const minimizing = useRef<{ bounds: DOMRect; color: string } | null>(null);
  const restoring = useRef<{ origin: DOMRect; groupIds: string[] } | null>(null);
  const capture = (
    action?: Extract<TileAction, { type: "minimize-group" | "restore-minimized" }>,
  ) => {
    const root = rootRef.current;
    const tile =
      canAnimate && action?.type === "minimize-group" ? findTile(root, action.groupId) : null;
    minimizing.current = tile
      ? {
          bounds: tile.getBoundingClientRect(),
          color: getComputedStyle(tile).getPropertyValue("--tile-group-accent"),
        }
      : null;
    const origin =
      canAnimate && action?.type === "restore-minimized" ? tileBounds(stackRef.current) : null;
    restoring.current =
      origin?.width && origin.height
        ? {
            origin,
            groupIds: getTileGroups(layout)
              .filter(
                (group) => group.minimized && (!action?.groupId || action.groupId === group.id),
              )
              .map((group) => group.id),
          }
        : null;
    before.current =
      canAnimate && root && !root.querySelector(":scope > [data-tile-native-preview]:not([hidden])")
        ? new Map(Array.from(tileElements(root), (tile) => [tile, tile.getBoundingClientRect()]))
        : null;
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts the Web Animations against committed positions before paint
  useLayoutEffect(() => {
    const previous = before.current;
    before.current = null;
    const from = minimizing.current;
    minimizing.current = null;
    const returning = restoring.current;
    restoring.current = null;
    if (!previous && !from && !returning && canAnimate && !manipulating) return;
    const running = animations.current;
    for (const animation of running) animation.cancel();
    running.clear();
    const root = rootRef.current;
    if (!canAnimate || !root) return;
    const easing = getComputedStyle(root).getPropertyValue("--ease-drawer").trim() || "ease-out";
    const animateOutline = (bounds: DOMRect, target: DOMRect, color: string, reverse = false) => {
      if (!bounds.width || !bounds.height || !target.width || !target.height) return;
      const outline = document.createElement("div");
      outline.className = "workspace-minimizing-tile";
      outline.setAttribute("aria-hidden", "true");
      Object.assign(outline.style, {
        left: `${bounds.left}px`,
        top: `${bounds.top}px`,
        width: `${bounds.width}px`,
        height: `${bounds.height}px`,
        color,
      });
      document.body.append(outline);
      const animation = outline.animate(
        [
          { transform: "none", opacity: 0.85 },
          {
            transform: `translate(${target.x + target.width / 2 - bounds.x - bounds.width / 2}px, ${target.y + target.height / 2 - bounds.y - bounds.height / 2}px) scale(${target.width / bounds.width}, ${target.height / bounds.height})`,
            opacity: 0.28,
          },
        ],
        { duration: durationMs, easing, direction: reverse ? "reverse" : "normal" },
      );
      animation.id = reverse ? "tile-restore-motion" : "tile-minimize-motion";
      running.add(animation);
      const remove = () => {
        outline.remove();
        running.delete(animation);
      };
      void animation.finished.then(remove, remove);
    };
    const target = tileBounds(stackRef.current);
    if (from && target) animateOutline(from.bounds, target, from.color);
    if (returning) {
      const restored = getTileGroups(layout).filter(
        (group) => !group.minimized && returning.groupIds.includes(group.id),
      );
      for (const group of restored) {
        const tile = findTile(root, group.id);
        if (tile) {
          animateOutline(
            tile.getBoundingClientRect(),
            returning.origin,
            getComputedStyle(tile).getPropertyValue("--tile-group-accent"),
            true,
          );
        }
      }
    }
    if (!previous || root.querySelector(":scope > [data-tile-native-preview]:not([hidden])"))
      return;
    for (const tile of tileElements(root)) {
      const last = previous.get(tile);
      const next = tile.getBoundingClientRect();
      if (!next.width || !next.height) continue;
      if (
        last &&
        Math.abs(last.left - next.left) < 0.5 &&
        Math.abs(last.top - next.top) < 0.5 &&
        Math.abs(last.width - next.width) < 0.5 &&
        Math.abs(last.height - next.height) < 0.5
      ) {
        continue;
      }
      const frames =
        last?.width && last.height
          ? [
              {
                transformOrigin: "0 0",
                transform: `translate(${last.left - next.left}px, ${last.top - next.top}px) scale(${last.width / next.width}, ${last.height / next.height})`,
              },
              { transformOrigin: "0 0", transform: "none" },
            ]
          : [{ opacity: 0 }, { opacity: 1 }];
      const animation = tile.animate(frames, { duration: durationMs, easing });
      animation.id = "tile-layout-motion";
      running.add(animation);
      void animation.finished.then(
        () => running.delete(animation),
        () => running.delete(animation),
      );
    }
    // The layout identity marks the commit that consumes the captured positions.
  }, [layout, canAnimate, durationMs, manipulating, rootRef, stackRef]);

  return capture;
}
