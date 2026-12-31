import type { ReactNode } from "react";

import { cn, isMacPlatform } from "~/lib/utils";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { useSidebarFilter } from "./SidebarFilterContext";
import { type SidebarFilterKindId } from "@weave/client-runtime/state/sidebar-filters";
import { pressedFilterMode } from "./pressedFilterMode";

/** What a press does now. The arcs' filter cannot leave one out. */
function filterHint(kind: SidebarFilterKindId, mode: "only" | "hide" | null) {
  const modified = `${isMacPlatform(navigator.platform) ? "Command" : "Ctrl"}+click`;
  if (mode === "hide") return `Hidden. ${modified} to show these again`;
  if (mode === "only") return "Showing only these. Click to show all again";
  return kind === "arc"
    ? "Click to show only these"
    : `Click to show only these, ${modified} to hide`;
}

/**
 * One symbol of a thread row that filters the list by what it stands for. It reaches halfway to
 * its neighbors, so there is no dead space between them and none covers another.
 */
export function RowFilterSymbol({
  kind,
  value,
  name,
  className,
  children,
}: {
  readonly kind: SidebarFilterKindId;
  /** The filter value it stands for. */
  readonly value: string;
  readonly name: string;
  readonly className?: string | undefined;
  readonly children: ReactNode;
}) {
  const { mode, toggle } = useSidebarFilter(kind, value);
  const hint = filterHint(kind, mode);
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            // The filter panel offers the same with the keyboard, without six stops in every row.
            tabIndex={-1}
            aria-label={name}
            aria-description={hint}
            aria-pressed={mode !== null}
            data-row-filter={kind}
            // The focus stays where it is, such as in the message being written.
            onMouseDown={(event) => event.preventDefault()}
            onClick={(event) => {
              event.stopPropagation();
              toggle(pressedFilterMode(event), event.currentTarget);
            }}
            className={cn(
              "-mx-0.75 inline-flex h-5 shrink-0 cursor-pointer items-center rounded-sm px-0.75 outline-none hover:bg-foreground/10 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              mode === "only" && "bg-primary/15 hover:bg-primary/15",
              mode === "hide" && "bg-foreground/10 opacity-60",
              className,
            )}
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipPopup side="top">
        <p className="font-medium">{name}</p>
        <p className="mt-0.5 text-muted-foreground">{hint}</p>
      </TooltipPopup>
    </Tooltip>
  );
}
