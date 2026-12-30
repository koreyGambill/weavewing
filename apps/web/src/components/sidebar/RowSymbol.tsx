import type { ReactNode } from "react";

import { cn } from "~/lib/utils";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

/** One symbol of a thread row, as tall as a pointer needs, with its name on hover. */
export function RowSymbol({
  name,
  detail,
  className,
  children,
}: {
  readonly name: string;
  /** More to read on hover. */
  readonly detail?: string;
  readonly className?: string | undefined;
  readonly children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            role="img"
            aria-label={name}
            className={cn("inline-flex h-5 shrink-0 items-center", className)}
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipPopup side="top">
        {detail === undefined ? (
          name
        ) : (
          <>
            <p className="font-medium">{name}</p>
            <p className="mt-0.5 line-clamp-6">{detail}</p>
          </>
        )}
      </TooltipPopup>
    </Tooltip>
  );
}
