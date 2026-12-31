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
const LEAVE_OUT_AFTER_MS = 3_000;

export interface OtherHits {
  readonly count: HitCount;
  /** Whether a hit belongs to the count. One that came too late does not. */
  readonly includes: (key: string) => boolean;
}

/**
 * What each profile's line counts, from the keys of its hits, or null for no line. A count shows
 * once the search is over, so it never changes under the reader; until then that of the search typed
 * on from stays. A slow linked computer is left out, but not the one that knows the profiles.
 */
export function useOtherHits(
  query: string,
  search: { readonly isPending: boolean; readonly awaitsHome: boolean },
  found: Readonly<Record<string, ReadonlyArray<string>>>,
): (profile: Profile) => OtherHits | null {
  const { isPending, awaitsHome } = search;
  const isLate = useDelayedStatus("other-hits", isPending || null, LOOKING_AFTER_MS) !== null;
  const isSlow = useDelayedStatus(query, isPending || null, LEAVE_OUT_AFTER_MS) !== null;
  const [settled, setSettled] = useState({ query: "", found, isCut: false });
  const isCut = settled.isCut && settled.query === query;
  const cuts = isPending && isSlow && !awaitsHome;
  const isStale =
    settled.query !== query ||
    settled.isCut !== cuts ||
    JSON.stringify(countsOf(settled.found)) !== JSON.stringify(countsOf(found));
  if (!isCut && (!isPending || cuts) && isStale) setSettled({ query, found, isCut: cuts });
  const isKnown = settled.query === query || isSameSearch(query, settled.query);
  return (profile) => {
    const keys = isKnown ? (settled.found[profile.id] ?? []) : [];
    if (keys.length > 0)
      return { count: keys.length, includes: (key) => !isCut || keys.includes(key) };
    return isPending && !isCut && isLate ? { count: "looking", includes: () => false } : null;
  };
}

const countsOf = (found: Readonly<Record<string, ReadonlyArray<string>>>) =>
  Object.entries(found).map(([id, keys]) => [id, keys.length]);

const hitsLabel = (profile: Profile, count: HitCount) =>
  count === "looking" ? `Looking in ${profile.name}…` : `${count} in ${profile.name}`;

/** Another profile's hits in a palette: one line, which opens them in place. */
export function otherHitsGroup(input: {
  readonly profile: Profile;
  readonly shown: OtherHits | null;
  readonly hits: ReadonlyArray<CommandPaletteGroup["items"][number]>;
  readonly opened: ReturnType<typeof useOpenedHits>;
  /** Named above the line when the open profile has no hits. */
  readonly nothingIn: Profile | null;
}): ReadonlyArray<CommandPaletteGroup> {
  const { profile, shown, hits, opened, nothingIn } = input;
  if (shown === null) return [];
  const { count } = shown;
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
      items: isOpen ? [line, ...hits.filter(({ value }) => shown.includes(value))] : [line],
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
