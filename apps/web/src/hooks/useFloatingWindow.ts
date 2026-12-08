import { useRef, useState, type ComponentProps, type CSSProperties, type RefObject } from "react";

export interface FloatingWindowResizeEdges {
  readonly top?: boolean;
  readonly right?: boolean;
  readonly bottom?: boolean;
  readonly left?: boolean;
}

export interface FloatingWindowSize {
  readonly width: number;
  readonly height: number;
}

interface FloatingWindowOptions {
  readonly minWidth?: number;
  readonly minHeight?: number;
}

const DEFAULT_MIN_WIDTH = 240;
const DEFAULT_MIN_HEIGHT = 200;
const KEYBOARD_STEP_PX = 20;

function capturePointer(target: Element, pointerId: number): void {
  try {
    target.setPointerCapture(pointerId);
  } catch {
    // Synthetic events and ended pointers have no active pointer id to capture.
  }
}

export function useFloatingWindow(
  popupRef: RefObject<HTMLElement | null>,
  topInset: number,
  options?: FloatingWindowOptions,
) {
  const minWidth = options?.minWidth ?? DEFAULT_MIN_WIDTH;
  const minHeight = options?.minHeight ?? DEFAULT_MIN_HEIGHT;
  const [position, setPosition] = useState({ x: 0, y: 0 });
  const [size, setSize] = useState<FloatingWindowSize | null>(null);
  const moveDrag = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const resizeDrag = useRef<{
    readonly pointerId: number;
    readonly edges: FloatingWindowResizeEdges;
    readonly startX: number;
    readonly startY: number;
    readonly startLeft: number;
    readonly startTop: number;
    readonly startRight: number;
    readonly startBottom: number;
    readonly startTx: number;
    readonly startTy: number;
  } | null>(null);

  const moveFloatingPopup = (x: number, y: number, left: number, top: number) => {
    const popup = popupRef.current;
    if (!popup) return;
    setPosition({
      x: Math.max(-left, Math.min(x, window.innerWidth - popup.offsetWidth - left)),
      y: Math.max(topInset - top, Math.min(y, window.innerHeight - popup.offsetHeight - top)),
    });
  };

  const applyResize = (
    edges: FloatingWindowResizeEdges,
    dx: number,
    dy: number,
    origin: {
      readonly startLeft: number;
      readonly startTop: number;
      readonly startRight: number;
      readonly startBottom: number;
      readonly startTx: number;
      readonly startTy: number;
    },
  ) => {
    const maxW = Math.max(minWidth, window.innerWidth);
    const maxH = Math.max(minHeight, window.innerHeight - topInset);
    let left = origin.startLeft;
    let right = origin.startRight;
    let top = origin.startTop;
    let bottom = origin.startBottom;

    if (edges.left) {
      left = Math.max(0, Math.min(origin.startLeft + dx, origin.startRight - minWidth));
    }
    if (edges.right) {
      right = Math.min(
        window.innerWidth,
        Math.max(origin.startRight + dx, origin.startLeft + minWidth),
      );
    }
    if (edges.top) {
      top = Math.max(topInset, Math.min(origin.startTop + dy, origin.startBottom - minHeight));
    }
    if (edges.bottom) {
      bottom = Math.min(
        window.innerHeight,
        Math.max(origin.startBottom + dy, origin.startTop + minHeight),
      );
    }

    const width = Math.min(maxW, Math.round(right - left));
    const height = Math.min(maxH, Math.round(bottom - top));
    // Floating panels and modals anchor from the top-right edge, so expanding right shifts translate.x
    // and expanding upward shifts translate.y to keep the opposite edge pinned in place.
    const nextTx = Math.round(origin.startTx + (right - origin.startRight));
    const nextTy = Math.round(origin.startTy + (top - origin.startTop));

    setSize({ width, height });
    if (nextTx !== position.x || nextTy !== position.y) {
      setPosition({ x: nextTx, y: nextTy });
    }
  };

  const moveHandle = {
    onPointerDown: (event) => {
      const bounds = popupRef.current?.getBoundingClientRect();
      if (event.button !== 0 || !bounds) return;
      capturePointer(event.currentTarget, event.pointerId);
      moveDrag.current = {
        x: event.clientX - position.x,
        y: event.clientY - position.y,
        left: bounds.left - position.x,
        top: bounds.top - position.y,
      };
    },
    onPointerMove: (event) => {
      const start = moveDrag.current;
      if (start)
        moveFloatingPopup(event.clientX - start.x, event.clientY - start.y, start.left, start.top);
    },
    onKeyDown: (event) => {
      const delta = {
        ArrowLeft: [-16, 0],
        ArrowRight: [16, 0],
        ArrowUp: [0, -16],
        ArrowDown: [0, 16],
      }[event.key];
      const bounds = popupRef.current?.getBoundingClientRect();
      if (!delta || !bounds) return;
      event.preventDefault();
      moveFloatingPopup(
        position.x + delta[0]!,
        position.y + delta[1]!,
        bounds.left - position.x,
        bounds.top - position.y,
      );
    },
    onLostPointerCapture: () => {
      moveDrag.current = null;
    },
  } satisfies ComponentProps<"button">;

  const resizeHandle = (edges: FloatingWindowResizeEdges) =>
    ({
      onPointerDown: (event) => {
        const bounds = popupRef.current?.getBoundingClientRect();
        if (event.button !== 0 || !bounds) return;
        event.preventDefault();
        event.stopPropagation();
        capturePointer(event.currentTarget, event.pointerId);
        resizeDrag.current = {
          pointerId: event.pointerId,
          edges,
          startX: event.clientX,
          startY: event.clientY,
          startLeft: bounds.left,
          startTop: bounds.top,
          startRight: bounds.right,
          startBottom: bounds.bottom,
          startTx: position.x,
          startTy: position.y,
        };
      },
      onPointerMove: (event) => {
        const active = resizeDrag.current;
        if (!active || active.pointerId !== event.pointerId) return;
        applyResize(
          active.edges,
          event.clientX - active.startX,
          event.clientY - active.startY,
          active,
        );
      },
      onPointerUp: (event) => {
        if (resizeDrag.current?.pointerId === event.pointerId) {
          resizeDrag.current = null;
        }
      },
      onLostPointerCapture: () => {
        resizeDrag.current = null;
      },
      onDoubleClick: () => {
        setSize(null);
      },
      onKeyDown: (event) => {
        const delta = {
          ArrowLeft: [-KEYBOARD_STEP_PX, 0],
          ArrowRight: [KEYBOARD_STEP_PX, 0],
          ArrowUp: [0, -KEYBOARD_STEP_PX],
          ArrowDown: [0, KEYBOARD_STEP_PX],
        }[event.key];
        const bounds = popupRef.current?.getBoundingClientRect();
        if (!delta || !bounds) return;
        const dx = edges.left || edges.right ? delta[0]! : 0;
        const dy = edges.top || edges.bottom ? delta[1]! : 0;
        if (dx === 0 && dy === 0) return;
        event.preventDefault();
        applyResize(edges, dx, dy, {
          startLeft: bounds.left,
          startTop: bounds.top,
          startRight: bounds.right,
          startBottom: bounds.bottom,
          startTx: position.x,
          startTy: position.y,
        });
      },
    }) satisfies ComponentProps<"button">;

  const floatingStyle: CSSProperties = {
    translate: `${position.x}px ${position.y}px`,
    ...(size
      ? {
          width: size.width,
          height: size.height,
          maxWidth: "none",
          maxHeight: "none",
        }
      : {}),
  };

  return { floatingStyle, floatingSize: size, moveHandle, resizeHandle };
}
