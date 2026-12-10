import { cn } from "../lib/utils";
import { MenuItemDetail } from "../components/ui/menu";
import type { ViewTarget } from "./viewRegistry";

export interface ViewCountProps {
  readonly target: ViewTarget;
  readonly mark?: "badge" | "dot" | undefined;
}

export function ViewCount({
  children,
  mark,
  alert = false,
  warning = false,
}: {
  children: number | string;
  alert?: boolean;
  /** Amber, for a count that holds work up, short of an alert. */
  warning?: boolean;
  mark: ViewCountProps["mark"];
}) {
  if (!mark)
    return (
      <MenuItemDetail>
        {warning ? <span className="text-warning-foreground">{children}</span> : children}
      </MenuItemDetail>
    );
  if (mark === "dot" || typeof children === "string") {
    return (
      <span
        data-view-mark
        className={cn(
          "pointer-events-none absolute -right-1 -top-1 size-2 rounded-full ring-2 ring-background",
          alert ? "bg-destructive" : "bg-warning",
        )}
      >
        <span className="sr-only">{children}</span>
      </span>
    );
  }
  return (
    <span
      data-view-mark
      className={cn(
        "pointer-events-none absolute -right-2 -top-2 min-w-3.5 rounded-full px-0.5 text-center text-3xs leading-3.5 ring-2 ring-background",
        alert
          ? "bg-destructive text-white"
          : warning
            ? "bg-warning text-black"
            : "bg-primary text-primary-foreground",
      )}
    >
      {children > 99 ? "99+" : children}
    </span>
  );
}
