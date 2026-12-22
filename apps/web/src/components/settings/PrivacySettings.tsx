import { Link } from "@tanstack/react-router";
import { AuthSettingsWriteScope, isManagedSettingPath, type EnvironmentId } from "@weave/contracts";

import { useEnvironment } from "~/state/environments";
import { useUpdateEnvironmentSettings } from "~/hooks/useSettings";
import { useManagedPolicy } from "~/state/managedPolicy";
import { useEnvironmentScope } from "~/state/session";
import { ManagedNotice } from "../ManagedPolicy";
import { Switch } from "../ui/switch";
import { Button } from "../ui/button";
import { MobileAppSettingsRow } from "./MobileAppSettingsRow";
import { RemoteMediaSettingsRow } from "./RemoteMediaSettingsRow";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { searchableSetting } from "./settingsSearch";

/** Points at Environments, where remote access is turned on and devices are paired. */
export function PrivacyDeviceRows({ environmentId }: { readonly environmentId: EnvironmentId }) {
  return (
    <>
      <MobileAppSettingsRow />
      <SettingsRow
        title="Remote access and pairing"
        description="Choose how other devices reach this computer, and pair them, in Environments."
        control={
          <Button
            variant="outline"
            size="sm"
            render={
              <Link
                to="/settings/connections"
                search={{ machine: environmentId }}
                hash="remote-access"
              />
            }
          >
            Open Environments
          </Button>
        }
      />
    </>
  );
}

export function PrivacySettings({ environmentId }: { environmentId: EnvironmentId }) {
  const environment = useEnvironment(environmentId);
  const policy = useManagedPolicy(environmentId);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const automaticUpdates = environment?.serverConfig?.settings.enableProviderUpdateChecks === true;
  const managedUpdates = isManagedSettingPath(policy, "enableProviderUpdateChecks")
    ? `Managed by ${policy?.organization}.`
    : undefined;
  return (
    <>
      <SettingsSection id="chat-content" title="Chat content">
        <SettingsRow
          title="Your providers"
          description="The provider you select for a thread can receive its prompts, attachments and tool results."
          control={
            <Button variant="outline" size="sm" render={<Link to="/settings/providers" />}>
              Providers
            </Button>
          }
        />
        <RemoteMediaSettingsRow />
      </SettingsSection>
      <SettingsSection {...searchableSetting("what-weavewing-sends")}>
        <SettingsRow
          {...searchableSetting("provider-update-checks")}
          description="The server checks for provider updates and fetches model catalogs. The local environment also controls desktop update checks. Check manually from Providers or desktop About."
          managed={managedUpdates}
          status={managedUpdates ? <ManagedNotice>{managedUpdates}</ManagedNotice> : null}
          control={
            <Switch
              checked={automaticUpdates}
              disabled={!canWrite || environment?.connection.phase !== "connected"}
              onCheckedChange={(checked) =>
                updateSettings({ enableProviderUpdateChecks: Boolean(checked) })
              }
              aria-label="Check for updates automatically"
            />
          }
        />
        <SettingsRow
          title="Mobile app updates"
          description="Mobile builds with over-the-air updates enabled contact Expo to check for updates at launch and when you return to the app after a while."
        />
        <SettingsRow
          title="Git and pull requests"
          description="Git contacts configured remotes for fetches and pushes. Pull request lookups contact your source control service."
          control={
            <Button variant="outline" size="sm" render={<Link to="/settings/source-control" />}>
              Source control
            </Button>
          }
        />
        <SettingsRow
          title="Diagnostics exports"
          description="If you configure OpenTelemetry export, diagnostics go to the endpoints you set."
          control={
            <Button
              variant="outline"
              size="sm"
              render={
                <Link
                  to="/settings/diagnostics"
                  search={{ machine: environmentId }}
                  hash="telemetry-export"
                />
              }
            >
              Diagnostics
            </Button>
          }
        />
      </SettingsSection>
    </>
  );
}
