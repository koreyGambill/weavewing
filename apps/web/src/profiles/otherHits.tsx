import type { Profile } from "@weave/contracts";
import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import { useState } from "react";

import type {
  CommandPaletteActionItem,
  CommandPaletteGroup,
} from "../components/CommandPalette.logic";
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

const hitsLabel = (profile: Profile, count: number) => `${count} in ${profile.name}`;

/** Another profile's hits in a palette: one line, which opens them in place. */
export function otherHitsGroup(input: {
  readonly profile: Profile;
  readonly hits: ReadonlyArray<CommandPaletteGroup["items"][number]>;
  readonly opened: ReturnType<typeof useOpenedHits>;
  /** Named above the line when the open profile has no hits. */
  readonly nothingIn: Profile | null;
}): ReadonlyArray<CommandPaletteGroup> {
  const { profile, hits, opened, nothingIn } = input;
  if (hits.length === 0) return [];
  const isOpen = opened.isOpen(profile);
  const Chevron = isOpen ? ChevronDownIcon : ChevronRightIcon;
  const line: CommandPaletteActionItem = {
    kind: "action",
    value: `${OTHER_HITS}${profile.id}`,
    title: hitsLabel(profile, hits.length),
    searchTerms: [],
    icon: <ProfileTile profile={profile} filled small />,
    titleTrailingContent: <Chevron aria-hidden className="size-4 text-muted-foreground" />,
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
  readonly count: number;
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
      <Chevron aria-hidden className="size-4 shrink-0 text-sidebar-muted-foreground" />
    </li>
  );
}
