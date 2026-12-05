import { useRef, useState, type RefObject, type ComponentProps } from "react";

export function useFloatingWindow(popupRef: RefObject<HTMLElement | null>, topInset: number) {
  const [position, setPosition] = useState({ x: 0, y: 0 });
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const moveFloatingPopup = (x: number, y: number, left: number, top: number) => {
    const popup = popupRef.current;
    if (!popup) return;
    setPosition({
      x: Math.max(-left, Math.min(x, window.innerWidth - popup.offsetWidth - left)),
      y: Math.max(topInset - top, Math.min(y, window.innerHeight - popup.offsetHeight - top)),
    });
  };

  const moveHandle = {
    onPointerDown: (event) => {
      const bounds = popupRef.current?.getBoundingClientRect();
      if (event.button !== 0 || !bounds) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = {
        x: event.clientX - position.x,
        y: event.clientY - position.y,
        left: bounds.left - position.x,
        top: bounds.top - position.y,
      };
    },
    onPointerMove: (event) => {
      const start = drag.current;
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
      drag.current = null;
    },
  } satisfies ComponentProps<"button">;

  return { floatingStyle: { translate: `${position.x}px ${position.y}px` }, moveHandle };
}
