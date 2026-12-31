import type { EnvironmentMachineKind } from "@weave/contracts";
import { ArrowDownLeftIcon, ArrowUpRightIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import { EnvironmentMachineIcon } from "./EnvironmentMachineIcon";

/**
 * Green for this computer, cyan for another, and gray where that is not known, as in a browser.
 * Not orange, which says that something needs the user.
 */
export const computerLocalityClass = (onThisComputer: boolean | null) =>
  onThisComputer === null
    ? "text-muted-foreground"
    : onThisComputer
      ? "text-success-foreground"
      : "text-cyan-600 dark:text-cyan-400";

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

/** A machine's symbol, in the color that says whether it is this computer. */
export function ComputerSymbol({
  machine,
  onThisComputer,
}: {
  readonly machine: EnvironmentMachineKind;
  /** Null where it is not known, as in a browser. */
  readonly onThisComputer: boolean | null;
}) {
  return (
    <EnvironmentMachineIcon
      aria-hidden
      kind={machine}
      className={cn("size-3.5 shrink-0", computerLocalityClass(onThisComputer))}
    />
  );
}

/** Where something runs: the machine's symbol, then an arrow in for this computer or out for another. */
export function ComputerMark({
  machine,
  onThisComputer,
}: {
  readonly machine: EnvironmentMachineKind;
  readonly onThisComputer: boolean;
}) {
  return (
    <span
      data-locality={onThisComputer ? "this-computer" : "another-machine"}
      className="inline-flex shrink-0 items-center gap-0.5"
    >
      <ComputerSymbol machine={machine} onThisComputer={onThisComputer} />
      <ComputerArrow onThisComputer={onThisComputer} />
    </span>
  );
}
