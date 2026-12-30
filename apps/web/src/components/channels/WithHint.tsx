import type { ReactElement } from "react";

import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

/** Shows `hint` while the pointer or focus is on `children`, such as a name that may be cut off. */
export function WithHint({ hint, children }: { hint: string; children: ReactElement }) {
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipPopup className="max-w-xs wrap-anywhere">{hint}</TooltipPopup>
    </Tooltip>
  );
}
