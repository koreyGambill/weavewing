import { observeResize } from "~/lib/observeResize";

const CARD_GAP = 10;

export type CommentPosition = {
  boundary: Element;
  side: "right" | "bottom";
  anchor: { contextElement: HTMLElement; getBoundingClientRect: () => DOMRect };
};

export function observeCommentPosition(
  root: HTMLElement,
  widthRem: number,
  passageRect: () => DOMRect | undefined,
  markerRect: () => DOMRect | undefined,
  setPosition: (position: CommentPosition) => void,
) {
  const viewport = root.ownerDocument.documentElement;
  const boundary =
    root.closest('[data-tile-content], [data-chat-column="pane"], [data-side-chat-pane]') ??
    viewport;
  let side: CommentPosition["side"] | undefined;
  const measure = () => {
    const tile = boundary.getBoundingClientRect();
    const right = Math.max(markerRect()?.right ?? 0, passageRect()?.right ?? 0);
    const rem = Number.parseFloat(getComputedStyle(viewport).fontSize);
    const width = Math.min(widthRem * rem, viewport.clientWidth - 2 * rem);
    // Include Base UI's collision padding and the two popup borders.
    const next =
      Math.min(tile.right, viewport.clientWidth) - right >= width + CARD_GAP + 7
        ? "right"
        : "bottom";
    if (side === next) return;
    side = next;
    setPosition({
      boundary,
      side: next,
      anchor: {
        contextElement: root,
        getBoundingClientRect: () => {
          const marker = markerRect();
          const passage = passageRect() ?? marker ?? root.getBoundingClientRect();
          if (next === "right") {
            return new DOMRect(
              Math.max(marker?.right ?? 0, passage.right),
              marker?.top ?? passage.top,
            );
          }
          const bounds = boundary.getBoundingClientRect();
          const top = Math.max(0, bounds.top);
          const bottom = Math.min(viewport.clientHeight, bounds.bottom);
          const end = marker?.right ?? passage.right;
          // With the whole visible tile covered, place the card at its top edge.
          if (passage.top <= top && passage.bottom >= bottom) return new DOMRect(end, top);
          return new DOMRect(end, passage.top, 0, passage.height);
        },
      },
    });
  };
  measure();
  return observeResize([root, boundary, viewport], measure);
}

export function commentPopoverPosition(position: CommentPosition) {
  return {
    side: position.side,
    align: position.side === "right" ? "start" : "end",
    sideOffset: CARD_GAP,
    collisionAvoidance: {
      side: position.side === "right" ? "none" : "flip",
      align: "shift",
      fallbackAxisSide: "none",
    },
    collisionBoundary: position.boundary,
    anchor: position.anchor,
  } as const;
}
