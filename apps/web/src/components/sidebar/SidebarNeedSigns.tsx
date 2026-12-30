import {
  CircleAlertIcon,
  CircleHelpIcon,
  CircleXIcon,
  type LucideIcon,
  ShieldCheckIcon,
} from "lucide-react";

import { cn } from "~/lib/utils";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import type { SidebarNeedKind } from "./sidebarArcs.logic";

const SIGN: Record<
  SidebarNeedKind["kind"],
  { readonly Icon: LucideIcon; readonly text: (count: number) => string; readonly tone: string }
> = {
  approval: {
    Icon: ShieldCheckIcon,
    text: () => "Waits for your approval",
    tone: "text-warning-foreground",
  },
  held: {
    Icon: CircleAlertIcon,
    text: () => "Holds a message for you to send",
    tone: "text-warning-foreground",
  },
  question: {
    Icon: CircleHelpIcon,
    text: (count) => (count === 1 ? "1 question for you" : `${count} questions for you`),
    tone: "text-warning-foreground",
  },
  error: { Icon: CircleXIcon, text: () => "Stopped on an error", tone: "text-error-foreground" },
  limit: {
    Icon: CircleAlertIcon,
    text: () => "Hit a usage limit",
    tone: "text-warning-foreground",
  },
};

/** What a row waits on the user for: one thin sign per kind, with a number where more than one waits. */
export function SidebarNeedSigns({
  kinds,
  detail,
}: {
  readonly kinds: readonly SidebarNeedKind[];
  /** The words of the first of them. */
  readonly detail: string;
}) {
  return kinds.map(({ kind, count }, index) => {
    const { Icon, text, tone } = SIGN[kind];
    const name = `Needs you: ${text(count)}`;
    return (
      <Tooltip key={kind}>
        <TooltipTrigger
          render={
            <span
              role="img"
              aria-label={name}
              data-sidebar-need-sign={kind}
              className={cn(
                "inline-flex shrink-0 items-center gap-0.5 text-2xs font-medium tabular-nums",
                tone,
              )}
            />
          }
        >
          <Icon aria-hidden className="size-3.5" />
          {count > 1 ? count : null}
        </TooltipTrigger>
        <TooltipPopup className="max-w-80 break-words">
          {name}
          {index === 0 ? <p>{detail}</p> : null}
        </TooltipPopup>
      </Tooltip>
    );
  });
}
