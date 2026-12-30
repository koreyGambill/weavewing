import { ArrowLeftRightIcon } from "lucide-react";
import type { KeybindingCommand } from "@weave/contracts";

import { ProfileIcon } from "./profileLook";
import { readProfiles } from "./profiles";
import { switchProfile, switchToNextProfile } from "./switchProfile";

/** Switching from the command palette. Nothing while there is only one profile. */
export function profilePaletteItems(iconClass: string) {
  const { profiles, open } = readProfiles();
  if (open === null) return [];
  return [
    ...profiles.flatMap((profile, index) => {
      if (profile.id === open.id) return [];
      return [
        {
          kind: "action" as const,
          value: `action:profile:${profile.id}`,
          title: `Switch to ${profile.name}`,
          searchTerms: ["profile", "switch", profile.name],
          icon: <ProfileIcon symbol={profile.symbol} className={iconClass} />,
          shortcutCommand: `profile.open.${index + 1}` as KeybindingCommand,
          run: async () => switchProfile(profile),
        },
      ];
    }),
    {
      kind: "action" as const,
      value: "action:next-profile",
      title: "Switch to the next profile",
      searchTerms: ["profile", "switch", "next"],
      icon: <ArrowLeftRightIcon className={iconClass} />,
      shortcutCommand: "profile.next" as const,
      run: async () => switchToNextProfile(),
    },
  ];
}
