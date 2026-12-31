import type { Profile, ProfileLook } from "@weave/contracts";
import {
  BookOpenIcon,
  BriefcaseIcon,
  CircleUserIcon,
  GlobeIcon,
  HeartIcon,
  HouseIcon,
  type LucideIcon,
  MusicIcon,
  SproutIcon,
  WrenchIcon,
} from "lucide-react";
import { createElement } from "react";

import { cn } from "~/lib/utils";

const SYMBOLS: Record<string, LucideIcon> = {
  briefcase: BriefcaseIcon,
  home: HouseIcon,
  book: BookOpenIcon,
  music: MusicIcon,
  sprout: SproutIcon,
  wrench: WrenchIcon,
  globe: GlobeIcon,
  heart: HeartIcon,
};
/** What a picker calls them. */
export const PROFILE_SYMBOL_NAMES: Record<ProfileLook["symbol"], string> = {
  briefcase: "Briefcase",
  home: "House",
  book: "Book",
  music: "Music",
  sprout: "Plant",
  wrench: "Wrench",
  globe: "Globe",
  heart: "Heart",
};
export const PROFILE_COLOR_NAMES: Record<ProfileLook["color"], string> = {
  indigo: "Indigo",
  emerald: "Green",
  rose: "Red",
  sky: "Blue",
  amber: "Brown",
  violet: "Violet",
};
const INDIGO = {
  fill: "bg-indigo-600 text-white",
  quiet: "bg-indigo-500/15 text-indigo-700 dark:text-indigo-300",
};
/** White on each fill is readable, and so is each quiet pair in both modes. */
const COLORS: Record<string, { readonly fill: string; readonly quiet: string }> = {
  indigo: INDIGO,
  emerald: {
    fill: "bg-emerald-700 text-white",
    quiet: "bg-emerald-500/15 text-emerald-800 dark:text-emerald-300",
  },
  rose: {
    fill: "bg-rose-600 text-white",
    quiet: "bg-rose-500/15 text-rose-700 dark:text-rose-300",
  },
  sky: { fill: "bg-sky-700 text-white", quiet: "bg-sky-500/15 text-sky-800 dark:text-sky-300" },
  amber: {
    fill: "bg-yellow-700 text-white",
    quiet: "bg-yellow-500/20 text-yellow-800 dark:text-yellow-300",
  },
  violet: {
    fill: "bg-violet-600 text-white",
    quiet: "bg-violet-500/15 text-violet-700 dark:text-violet-300",
  },
};

export const ProfileIcon = ({
  symbol,
  className,
}: Pick<Profile, "symbol"> & { readonly className?: string }) =>
  createElement(SYMBOLS[symbol] ?? CircleUserIcon, { "aria-hidden": true, className });
export const profileColors = ({ color }: Pick<Profile, "color">) => COLORS[color] ?? INDIGO;

export function ProfileTile({
  profile,
  filled,
  small = false,
}: {
  readonly profile: Profile;
  readonly filled: boolean;
  readonly small?: boolean;
}) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center justify-center",
        small ? "size-4 rounded-sm [&_svg]:size-2.5" : "size-6 rounded-md [&_svg]:size-3.5",
        profileColors(profile)[filled ? "fill" : "quiet"],
      )}
    >
      <ProfileIcon symbol={profile.symbol} />
    </span>
  );
}
