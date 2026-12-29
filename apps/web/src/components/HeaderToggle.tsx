import type { ReactNode } from "react";

import { Button } from "./ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";

/** An icon button in a panel's header, with a hint that says what its state means. */
export function HeaderToggle(props: {
  label: string;
  hint: string;
  pressed?: boolean;
  disabled?: boolean;
  size?: "icon-sm" | "icon-xs";
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            size={props.size ?? "icon-sm"}
            variant="ghost-toggle"
            aria-label={props.label}
            aria-pressed={props.pressed}
            disabled={props.disabled}
            onClick={props.onClick}
          />
        }
      >
        {props.children}
      </TooltipTrigger>
      <TooltipPopup>{props.hint}</TooltipPopup>
    </Tooltip>
  );
}
