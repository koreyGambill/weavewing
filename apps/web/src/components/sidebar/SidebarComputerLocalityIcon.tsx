import { CircleHelpIcon } from "lucide-react";

import { ComputerArrow } from "../ComputerMark";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

export function sidebarComputerLocalityLabel(
  onThisComputer: boolean | null,
  environmentLabel?: string | null,
): string {
  if (onThisComputer === null) return "Computer locality unknown";
  if (onThisComputer) return "On this computer";
  return environmentLabel ? `On another computer · ${environmentLabel}` : "On another computer";
}

/** Shows the physical computer's locality with the same marker in rows and filters. */
export function SidebarComputerLocalityIcon({
  onThisComputer,
  label,
  side = "top",
}: {
  onThisComputer: boolean | null;
  label: string;
  side?: "top" | "bottom";
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            role="img"
            aria-label={label}
            className="inline-flex shrink-0 items-center text-muted-foreground"
          />
        }
      >
        {onThisComputer === null ? (
          <CircleHelpIcon aria-hidden className="size-3.5" />
        ) : (
          <ComputerArrow onThisComputer={onThisComputer} className="size-3.5" />
        )}
      </TooltipTrigger>
      <TooltipPopup side={side}>{label}</TooltipPopup>
    </Tooltip>
  );
}
