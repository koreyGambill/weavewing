import { useAtomValue } from "@effect/atom-react";
import type { KeybindingCommand } from "@weave/contracts";

import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { shortcutLabelForCommand } from "~/keybindings";
import { cn } from "~/lib/utils";
import { primaryServerKeybindingsAtom } from "~/state/server";
import { ProfileTile } from "./profileLook";
import { useProfiles } from "./profiles";
import { switchProfile } from "./switchProfile";

/** Every profile as its symbol above the settings row; the open one also says its name. */
export function ProfileRow() {
  const { profiles, open } = useProfiles();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  if (open === null) return null;
  return (
    <div className="@container/profiles min-w-0">
      <div role="group" aria-label="Profiles" className="flex min-w-0 items-center gap-0.5">
        {profiles.map((profile, index) => {
          const isOpen = profile.id === open.id;
          const shortcut = shortcutLabelForCommand(
            keybindings,
            `profile.open.${index + 1}` as KeybindingCommand,
          );
          return (
            <Tooltip key={profile.id}>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    aria-pressed={isOpen}
                    aria-label={profile.name}
                    onClick={() => switchProfile(profile)}
                    className={cn(
                      "flex h-8 items-center rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                      isOpen
                        ? "min-w-8 overflow-hidden bg-accent ps-1 pe-2"
                        : "w-7 shrink-0 justify-center hover:bg-accent/60 @min-[11rem]/profiles:w-8",
                    )}
                  />
                }
              >
                <ProfileTile profile={profile} filled={isOpen} />
                {isOpen ? (
                  <span className="ms-2 truncate text-sm font-medium">{profile.name}</span>
                ) : null}
              </TooltipTrigger>
              <TooltipPopup side="top">
                {profile.name}
                {shortcut ? ` · ${shortcut}` : ""}
              </TooltipPopup>
            </Tooltip>
          );
        })}
      </div>
    </div>
  );
}
