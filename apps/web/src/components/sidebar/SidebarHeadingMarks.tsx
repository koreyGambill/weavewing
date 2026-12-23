import { FolderIcon, FolderOpenIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

interface Goals {
  readonly done: number;
  readonly total: number;
}

const RADIUS = 6;
const LENGTH = 2 * Math.PI * RADIUS;
const DOT = LENGTH / 20;

export const arcGoalsText = ({ done, total }: Goals) =>
  total > 0 ? `${done} of ${total} goals done` : "no goals yet";

/** An arc's mark: a ring that closes as its goals get done, dotted while it has none. */
export function SidebarArcMark({ goals, onClick }: { goals: Goals; onClick: () => void }) {
  const counted = goals.total > 0;
  const complete = counted && goals.done >= goals.total;
  const ring = { cx: 8, cy: 8, r: RADIUS };
  return (
    <Tooltip>
      {/* It sits above the heading's own click target, so it passes clicks on. */}
      <TooltipTrigger render={<span className="relative z-10 flex" onClick={onClick} />}>
        <svg
          aria-hidden
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          className={cn("size-4 shrink-0", complete ? "text-success" : "text-primary")}
        >
          <circle
            {...ring}
            opacity={counted ? 0.25 : 0.6}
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
      <TooltipPopup side="top">Arc: {arcGoalsText(goals)}</TooltipPopup>
    </Tooltip>
  );
}

/** A folder's mark, open or closed as the folder is. */
export function SidebarFolderMark({ open }: { open: boolean }) {
  const Icon = open ? FolderOpenIcon : FolderIcon;
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="flex shrink-0" />}>
        <Icon aria-hidden className="size-3.5" />
      </TooltipTrigger>
      <TooltipPopup side="top">Folder: keeps arcs and threads together.</TooltipPopup>
    </Tooltip>
  );
}
