import type { EnvironmentMachineKind } from "@weave/contracts";
import { ArrowDownLeftIcon, ArrowUpRightIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import { EnvironmentMachineIcon } from "./EnvironmentMachineIcon";

/** Not orange for another computer: orange says that something needs the user. */
export const computerLocalityClass = (onThisComputer: boolean) =>
  onThisComputer ? "text-success-foreground" : "text-muted-foreground";

export function ComputerArrow({
  onThisComputer,
  className = "size-3",
}: {
  readonly onThisComputer: boolean;
  readonly className?: string;
}) {
  const Arrow = onThisComputer ? ArrowDownLeftIcon : ArrowUpRightIcon;
  return (
    <Arrow
      aria-hidden
      className={cn("shrink-0", computerLocalityClass(onThisComputer), className)}
    />
  );
}

/**
 * Where something runs: the machine's symbol, then an arrow in for this computer or out for another.
 * Either can be left out. Its width depends only on which of them it has, so marks line up in a list.
 */
export function ComputerMark({
  machine,
  onThisComputer,
  arrow = true,
}: {
  readonly machine: EnvironmentMachineKind | null;
  /** Null where it is not known, as in a browser. */
  readonly onThisComputer: boolean | null;
  readonly arrow?: boolean;
}) {
  return (
    <span className="inline-flex shrink-0 items-center gap-0.5">
      {machine ? (
        <EnvironmentMachineIcon
          aria-hidden
          kind={machine}
          data-locality={
            onThisComputer === null
              ? undefined
              : onThisComputer
                ? "this-computer"
                : "another-machine"
          }
          className={cn("size-3.5 shrink-0", computerLocalityClass(onThisComputer ?? false))}
        />
      ) : null}
      {arrow && onThisComputer !== null ? <ComputerArrow onThisComputer={onThisComputer} /> : null}
    </span>
  );
}
