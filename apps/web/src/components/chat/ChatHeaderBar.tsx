import type { ReactNode } from "react";

import { isElectron } from "~/env";
import { cn } from "~/lib/utils";
import { WORKSPACE_TITLEBAR_INSET_CLASS } from "~/workspaceTitlebar";
import { WorkspaceTitlebar } from "../WorkspaceTitlebar";

/** The strip above a conversation that holds its `ChatHeader`. */
export function ChatHeaderBar({
  tiled,
  covering = false,
  reserveTitleBarControlInset,
  children,
}: {
  tiled: boolean;
  /** Paints over the header of the conversation being replaced; the titlebar's own is clear. */
  covering?: boolean;
  reserveTitleBarControlInset: boolean;
  children: ReactNode;
}) {
  return (
    <WorkspaceTitlebar>
      <header
        data-chat-header
        data-sidebar-resize-width="left"
        className={cn(
          "relative [[data-panel-animations=true]_&]:motion-safe:transition-[padding-left] [[data-panel-animations=true]_&]:motion-safe:duration-(--panel-animation-duration) [[data-panel-animations=true]_&]:motion-safe:ease-out",
          "bg-background",
          tiled && "wco:bg-transparent",
          covering && "bg-(--workspace-canvas-base)!",
          isElectron
            ? cn(
                "drag-region flex h-[var(--workspace-topbar-height)] min-h-[var(--workspace-topbar-height)] shrink-0 items-center px-3 sm:px-5",
                reserveTitleBarControlInset && "wco:pr-(--workspace-controls-right)",
              )
            : "flex h-[var(--workspace-topbar-height)] min-h-[var(--workspace-topbar-height)] shrink-0 items-center pl-(--workspace-gutter-start) pr-(--workspace-gutter-end)",
          WORKSPACE_TITLEBAR_INSET_CLASS,
        )}
      >
        {children}
      </header>
    </WorkspaceTitlebar>
  );
}
