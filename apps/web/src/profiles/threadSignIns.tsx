import {
  DEFAULT_SERVER_SETTINGS,
  type EnvironmentId,
  type ProfileId,
  type SignInSettings,
} from "@weave/contracts";
import type { UnifiedSettings } from "@weave/contracts/settings";
import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { UserRoundXIcon } from "lucide-react";

import type { ComposerBannerStackItem } from "../components/chat/ComposerBannerStack";
import { Button } from "../components/ui/button";
import { useMergedSettings } from "../hooks/useSettings";
import type { ProviderInstanceEntry } from "../providerInstances";
import { serverEnvironment } from "../state/server";
import { useProfiles } from "./profiles";
import { homeOf } from "./profiles.logic";

/**
 * The settings of the profile a thread lives in, which decide its accounts wherever it is shown.
 * Null without profiles, or where the open one's count.
 */
export function useSettingsOfHome(
  environmentId: EnvironmentId,
  thread: { readonly homeProfileId?: ProfileId | undefined } | null,
): UnifiedSettings | null {
  const all = useAtomValue(serverEnvironment.settingsByProfileAtom(environmentId));
  const home = thread?.homeProfileId;
  const further = home === undefined ? undefined : all?.profileSettings?.[home];
  const settings = useMergedSettings(further ?? all?.settings ?? DEFAULT_SERVER_SETTINGS);
  return thread === null || all?.profileSettings === undefined ? null : settings;
}

/**
 * Says before the next message that a thread's sign-in is no longer offered, and what takes over.
 * A turn that is running still finishes with it.
 */
export function useSignInNotOfferedItems(input: {
  readonly thread: {
    readonly homeProfileId?: ProfileId | undefined;
    readonly modelSelection: { readonly instanceId: string };
  } | null;
  readonly settings: SignInSettings | null;
  readonly entries: ReadonlyArray<ProviderInstanceEntry>;
  /** What the next message goes to. */
  readonly next: ProviderInstanceEntry | undefined;
}): ReadonlyArray<ComposerBannerStackItem> {
  const { thread, settings, entries, next } = input;
  const { profiles, open } = useProfiles();
  const navigate = useNavigate();
  const instanceId = thread?.modelSelection.instanceId;
  const home = thread === null ? undefined : homeOf(thread, profiles);
  if (
    home === undefined ||
    instanceId === undefined ||
    !settings?.withheldProviderInstances.some((id) => id === instanceId)
  )
    return [];
  const name = entries.find((entry) => entry.instanceId === instanceId)?.displayName ?? instanceId;
  return [
    {
      id: `sign-in-not-offered:${instanceId}`,
      variant: "warning",
      icon: <UserRoundXIcon />,
      title: `${home.name} no longer offers ${name}`,
      description:
        next === undefined
          ? `Choose another model to go on, or offer it again in the settings of ${home.name}.`
          : `Your next message goes to ${next.displayName}.`,
      // Settings change the open profile, so from another one the button would lead astray.
      actions:
        open?.id === home.id ? (
          <Button
            size="xs"
            variant="ghost"
            onClick={() => void navigate({ to: "/settings/providers" })}
          >
            Open settings
          </Button>
        ) : undefined,
    },
  ];
}
