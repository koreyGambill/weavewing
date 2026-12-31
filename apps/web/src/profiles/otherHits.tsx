import type { Profile } from "@weave/contracts";
import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import { useState } from "react";
import { isSameSearch } from "@weave/client-runtime/state/thread-search";

import type {
  CommandPaletteActionItem,
  CommandPaletteGroup,
} from "../components/CommandPalette.logic";
import { useDelayedStatus } from "../hooks/useDelayedStatus";
import { cn } from "../lib/utils";
import { ProfileTile } from "./profileLook";

/** What the value of every such line starts with. */
export const OTHER_HITS = "other-hits:";
const NONE: ReadonlyArray<string> = [];

/**
 * Which profiles' hits are open. They start closed for every query, so that typing in front of
 * others never shows another profile's titles.
 */
export function useOpenedHits(query: string) {
  const [opened, setOpened] = useState({ query, ids: NONE });
  const ids = opened.query === query ? opened.ids : NONE;
  return {
    isOpen: (profile: Profile) => ids.includes(profile.id),
    toggle: (profile: Profile) =>
      setOpened({
        query,
        ids: ids.includes(profile.id)
          ? ids.filter((id) => id !== profile.id)
          : [...ids, profile.id],
      }),
  };
}

/** How many hits a profile's line shows, or that they are still looked for. */
export type HitCount = number | "looking";
const LOOKING_AFTER_MS = 1_000;

/**
 * The count each profile's line shows, or null for no line. A count shows once the search is over,
 * so it never changes under the reader. Until then the line of the search typed on from stays.
 */
export function useHitCounts(
  query: string,
  isPending: boolean,
  counts: Readonly<Record<string, number>>,
): (profile: Profile) => HitCount | null {
  const found = JSON.stringify(counts);
  const [settled, setSettled] = useState({ query: "", found: "{}" });
  if (!isPending && (settled.query !== query || settled.found !== found))
    setSettled({ query, found });
  const isLate = useDelayedStatus("other-hits", isPending || null, LOOKING_AFTER_MS) !== null;
  const shown: Readonly<Record<string, number>> = !isPending
    ? counts
    : isSameSearch(query, settled.query)
      ? JSON.parse(settled.found)
      : {};
  return (profile) => shown[profile.id] || (isPending && isLate ? "looking" : null);
}

const hitsLabel = (profile: Profile, count: HitCount) =>
  count === "looking" ? `Looking in ${profile.name}…` : `${count} in ${profile.name}`;

/** Another profile's hits in a palette: one line, which opens them in place. */
export function otherHitsGroup(input: {
  readonly profile: Profile;
  readonly count: HitCount | null;
  readonly hits: ReadonlyArray<CommandPaletteGroup["items"][number]>;
  readonly opened: ReturnType<typeof useOpenedHits>;
  /** Named above the line when the open profile has no hits. */
  readonly nothingIn: Profile | null;
}): ReadonlyArray<CommandPaletteGroup> {
  const { profile, count, hits, opened, nothingIn } = input;
  if (count === null) return [];
  const isOpen = opened.isOpen(profile);
  const Chevron = isOpen ? ChevronDownIcon : ChevronRightIcon;
  const line: CommandPaletteActionItem = {
    kind: "action",
    value: `${OTHER_HITS}${profile.id}`,
    title: hitsLabel(profile, count),
    searchTerms: [],
    icon: <ProfileTile profile={profile} filled small />,
    ...(count === "looking"
      ? { disabled: true }
      : {
          titleTrailingContent: <Chevron aria-hidden className="size-4 text-muted-foreground" />,
        }),
    keepOpen: true,
    run: async () => opened.toggle(profile),
  };
  return [
    {
      value: `${OTHER_HITS}${profile.id}`,
      label: nothingIn === null ? "" : `Nothing in ${nothingIn.name}`,
      items: isOpen ? [line, ...hits] : [line],
    },
  ];
}

/** The same line in the thread list's search. */
export function OtherHitsRow(props: {
  readonly id: string;
  readonly profile: Profile;
  readonly count: HitCount;
  readonly isOpen: boolean;
  readonly isHighlighted: boolean;
  readonly onHighlight: () => void;
  readonly onToggle: () => void;
}) {
  const Chevron = props.isOpen ? ChevronDownIcon : ChevronRightIcon;
  return (
    <li
      id={props.id}
      role="option"
      aria-selected={props.isHighlighted}
      aria-expanded={props.isOpen}
      aria-disabled={props.count === "looking"}
      onMouseMove={props.onHighlight}
      // The search field keeps the focus, and with it the arrow keys.
      onMouseDown={(event) => event.preventDefault()}
      onClick={props.onToggle}
      className={cn(
        "flex min-h-9 cursor-pointer items-center gap-2 rounded-md px-2 text-sm text-sidebar-foreground",
        props.isHighlighted && "bg-sidebar-row-hover",
      )}
    >
      <ProfileTile profile={props.profile} filled small />
      <span className="min-w-0 flex-1 truncate">{hitsLabel(props.profile, props.count)}</span>
      {props.count === "looking" ? null : (
        <Chevron aria-hidden className="size-4 shrink-0 text-sidebar-muted-foreground" />
      )}
    </li>
  );
}
