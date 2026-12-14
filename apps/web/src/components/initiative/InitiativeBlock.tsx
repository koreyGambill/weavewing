import { useId, type ReactNode } from "react";
import { cn } from "../../lib/utils";

/** A titled section of the initiative page, with an optional count and action. */
export function InitiativeBlock({
  title,
  count,
  action,
  className,
  children,
}: {
  title: string;
  /** A number, or text such as "2+" when it may be short. */
  count?: number | string | undefined;
  action?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section
      aria-labelledby={id}
      className={cn("border-b border-border px-4 py-3 @3xl/initiative:order-none", className)}
    >
      <div className="mb-1.5 flex min-h-6 items-center gap-1.5 text-xs font-semibold">
        <h2 id={id}>{title}</h2>
        {count !== undefined && (
          <span className="font-medium text-muted-foreground tabular-nums">{count}</span>
        )}
        <span className="flex-1" />
        {action}
      </div>
      {children}
    </section>
  );
}
