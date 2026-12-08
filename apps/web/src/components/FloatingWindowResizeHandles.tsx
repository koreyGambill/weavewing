import type { ComponentProps } from "react";

import type { FloatingWindowResizeEdges } from "../hooks/useFloatingWindow";
import { cn } from "../lib/utils";

interface ResizeHandleSpec {
  readonly id: string;
  readonly label: string;
  readonly edges: FloatingWindowResizeEdges;
  readonly className: string;
  readonly corner?: "top-left" | "top-right" | "bottom-left" | "bottom-right";
}

const RESIZE_HANDLES: readonly ResizeHandleSpec[] = [
  {
    id: "top",
    label: "Resize top edge",
    edges: { top: true },
    className: "inset-x-3 top-0 h-1.5 cursor-ns-resize",
  },
  {
    id: "bottom",
    label: "Resize bottom edge",
    edges: { bottom: true },
    className: "inset-x-3 bottom-0 h-1.5 cursor-ns-resize",
  },
  {
    id: "left",
    label: "Resize left edge",
    edges: { left: true },
    className: "inset-y-3 left-0 w-1.5 cursor-ew-resize",
  },
  {
    id: "right",
    label: "Resize right edge",
    edges: { right: true },
    className: "inset-y-3 right-0 w-1.5 cursor-ew-resize",
  },
  {
    id: "top-left",
    label: "Resize top-left corner",
    edges: { top: true, left: true },
    className: "top-0 left-0 size-3.5 cursor-nwse-resize",
    corner: "top-left",
  },
  {
    id: "top-right",
    label: "Resize top-right corner",
    edges: { top: true, right: true },
    className: "top-0 right-0 size-3.5 cursor-nesw-resize",
    corner: "top-right",
  },
  {
    id: "bottom-left",
    label: "Resize bottom-left corner",
    edges: { bottom: true, left: true },
    className: "bottom-0 left-0 size-3.5 cursor-nesw-resize",
    corner: "bottom-left",
  },
  {
    id: "bottom-right",
    label: "Resize bottom-right corner",
    edges: { bottom: true, right: true },
    className: "right-0 bottom-0 size-4 cursor-nwse-resize",
    corner: "bottom-right",
  },
];

export function FloatingWindowResizeHandles({
  label,
  resizeHandle,
}: {
  readonly label: string;
  readonly resizeHandle: (edges: FloatingWindowResizeEdges) => ComponentProps<"button">;
}) {
  return (
    <>
      {RESIZE_HANDLES.map((spec) => (
        <button
          key={spec.id}
          type="button"
          aria-label={`${spec.label} of ${label}`}
          data-floating-resize={spec.id}
          data-resize-corner={spec.corner}
          className={cn(
            "absolute z-30 touch-none bg-transparent focus-visible:bg-border/60 focus-visible:outline-none",
            spec.className,
          )}
          {...resizeHandle(spec.edges)}
        />
      ))}
    </>
  );
}
