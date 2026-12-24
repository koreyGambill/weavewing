import { FolderIcon, FolderOpenIcon } from "lucide-react";

import { LAST_KNOWN } from "@weave/client-runtime/work-status";

import { cn } from "~/lib/utils";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

interface ArcGoals {
  readonly done: number;
  readonly total: number;
}

const RADIUS = 6;
const LENGTH = 2 * Math.PI * RADIUS;
const DOT = LENGTH / 20;

/** An arc's ring, which closes as its goals get done and is dotted while it has none. */
export function SidebarArcMark({
  goals,
  status,
  lastKnown = false,
  onClick,
}: {
  goals: ArcGoals;
  /** How the arc is going, in words. */
  status: readonly string[];
  /** Drawn without its color, as its computer does not answer. */
  lastKnown?: boolean | undefined;
  onClick: () => void;
}) {
  const counted = goals.total > 0;
  const complete = counted && goals.done >= goals.total;
  const text = `Arc: ${[...status, ...(goals.total > 0 ? [] : ["no goals yet"])].join(", ")}`;
  const ring = { cx: 8, cy: 8, r: RADIUS };
  return (
    <Tooltip>
      {/* It sits above the heading's own click target, so it passes clicks on. */}
      <TooltipTrigger render={<span className="relative z-10 flex shrink-0" onClick={onClick} />}>
        <svg
          role="img"
          aria-label={text}
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          className={cn(
            "size-4 shrink-0",
            lastKnown
              ? "text-sidebar-muted-foreground"
              : complete
                ? "text-success"
                : "text-sidebar-arc-name",
          )}
        >
          <circle
            {...ring}
            data-ring-track
            className={complete ? undefined : "text-sidebar-arc-track"}
            strokeDasharray={counted ? undefined : `${DOT} ${DOT}`}
          />
          {goals.done > 0 ? (
            <circle
              {...ring}
              strokeLinecap="round"
              strokeDasharray={`${(LENGTH * Math.min(goals.done, goals.total)) / goals.total} ${LENGTH}`}
              transform="rotate(-90 8 8)"
            />
          ) : null}
        </svg>
      </TooltipTrigger>
      <TooltipPopup side="top">{text}</TooltipPopup>
    </Tooltip>
  );
}

/** A folder's mark, open or closed as the folder is. */
export function SidebarFolderMark({ open, lastKnown }: { open: boolean; lastKnown: boolean }) {
  const Icon = open ? FolderOpenIcon : FolderIcon;
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="flex shrink-0" />}>
        <Icon aria-hidden className={cn("size-3.5", lastKnown && "opacity-60")} />
      </TooltipTrigger>
      <TooltipPopup side="top">
        <p>Folder: keeps arcs and threads together.</p>
        {lastKnown ? <p>{LAST_KNOWN}</p> : null}
      </TooltipPopup>
    </Tooltip>
  );
}
