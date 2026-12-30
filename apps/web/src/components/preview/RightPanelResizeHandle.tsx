import type { ComponentProps } from "react";
import type { ResizableWidthHandlers } from "~/hooks/useResizableWidth";
import { ResizeEdge } from "~/components/ui/resize-edge";
import { cn } from "~/lib/utils";

interface Props extends Pick<
  ComponentProps<"div">,
  "tabIndex" | "onKeyDown" | "aria-valuenow" | "aria-valuemin" | "aria-valuemax"
> {
  handlers: ResizableWidthHandlers;
  className?: string;
  label?: string;
}

export function RightPanelResizeHandle({ handlers, className, label, ...separatorProps }: Props) {
  return (
    <div
      role="separator"
      aria-label={label}
      aria-orientation="vertical"
      {...separatorProps}
      className={cn(
        "absolute inset-y-0 left-0 z-40 w-1 cursor-col-resize touch-none outline-none select-none [--resize-edge-center:0px] any-pointer-coarse:-left-2 any-pointer-coarse:w-4 any-pointer-coarse:[--resize-edge-center:50%]",
        className,
      )}
      {...handlers}
    >
      <ResizeEdge orientation="vertical" />
    </div>
  );
}
