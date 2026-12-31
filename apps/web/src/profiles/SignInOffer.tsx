import type { EnvironmentId, ProviderInstanceId } from "@weave/contracts";
import { useAtomValue } from "@effect/atom-react";

import { SettingsRow } from "../components/settings/settingsLayout";
import { Switch } from "../components/ui/switch";
import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../hooks/useSettings";
import { primaryEnvironmentIdAtom } from "../state/primaryEnvironment";
import { useProfiles } from "./profiles";

/** The open profile, where it decides for itself which sign-ins it offers, and whether it does. */
function useSignInOffer(environmentId: EnvironmentId, instanceId: ProviderInstanceId) {
  const { open } = useProfiles();
  const primary = useAtomValue(primaryEnvironmentIdAtom);
  const { withheldProviderInstances: withheld } = useEnvironmentSettings(environmentId);
  // Other computers know no profiles.
  if (open === null || environmentId !== primary) return null;
  return { profile: open, withheld, isOffered: !withheld.includes(instanceId) };
}

/** Says in the list of sign-ins that the open profile leaves one out. */
export function SignInNotOffered(props: {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
}) {
  const offer = useSignInOffer(props.environmentId, props.instanceId);
  return offer === null || offer.isOffered ? null : <> · Not offered in {offer.profile.name}</>;
}

export function SignInOfferRow(props: {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly isReadOnly: boolean;
}) {
  const { instanceId } = props;
  const offer = useSignInOffer(props.environmentId, instanceId);
  const update = useUpdateEnvironmentSettings(props.environmentId);
  if (offer === null) return null;
  const { profile, withheld, isOffered } = offer;
  const label = `Offer in ${profile.name}`;
  return (
    <SettingsRow
      title={label}
      description={
        isOffered
          ? "Each profile decides this for itself. The rest of this page applies to all profiles."
          : `Agents of ${profile.name} can't start or go on with it. The rest of this page applies to all profiles.`
      }
      control={
        <Switch
          aria-label={label}
          checked={isOffered}
          disabled={props.isReadOnly}
          onCheckedChange={(checked) => {
            const others = withheld.filter((id) => id !== instanceId);
            update({ withheldProviderInstances: checked ? others : [...others, instanceId] });
          }}
        />
      }
    />
  );
}
