import { userTurnAgeLabel } from "@weave/contracts";

import { cn } from "~/lib/utils";

/** Keep the turn count readable beside the actions in a narrow composer. */
export const TURN_AGE_ROW_SLOT = "@max-[30rem]:text-2xs";

/**
 * How many of the user's turns ago an item happened, such as "2 turns ago", as compact secondary
 * text. Nothing while the age is unknown. `className` says where it gives way to narrow hosts.
 */
export function TurnAgeLabel({
  turns,
  separated = false,
  verb,
  className,
}: {
  readonly turns: number | null;
  /** It follows another age, such as "5m", so a dot sets it apart. */
  readonly separated?: boolean;
  /** What happened then, such as "Proposed", where nothing nearby says. */
  readonly verb?: string;
  readonly className?: string;
}) {
  const age = userTurnAgeLabel(turns);
  if (age === null) return null;
  const label = verb === undefined ? age : `${verb} ${age.charAt(0).toLowerCase()}${age.slice(1)}`;
  return (
    <span
      data-turn-age
      className={cn(
        "shrink-0 text-xs leading-6 whitespace-nowrap tabular-nums text-muted-foreground",
        className,
      )}
    >
      {separated ? `· ${label}` : label}
    </span>
  );
}
