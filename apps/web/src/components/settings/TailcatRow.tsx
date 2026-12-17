import type { EnvironmentId, ServerTailcatStatus } from "@weave/contracts";

import { useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { requestConfirmDialog } from "~/confirmDialog";
import { Switch } from "../ui/switch";
import { ManagedNotice } from "../ManagedPolicy";
import { SettingsRow } from "./settingsLayout";
import { searchableSetting } from "./settingsSearch";
import { describeTailcatStatus } from "./ConnectionsSettings.logic";

/** Turns tailcat on or off for an environment; the server applies the change at once. */
export function TailcatRow({
  environmentId,
  enabled,
  status,
  managed,
  canWrite,
}: {
  readonly environmentId: EnvironmentId;
  readonly enabled: boolean;
  readonly status: ServerTailcatStatus | undefined;
  readonly managed: string | undefined;
  readonly canWrite: boolean;
}) {
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const statusDescription = describeTailcatStatus(enabled, status);
  const change = async (next: boolean) => {
    if (next) {
      const confirmed = await (requestConfirmDialog(
        "Turn on tailcat? Desktops and iPhones you pair can then reach this computer from any network through Tailscale's relays, with no tailnet. Anyone holding its tailcat address can reach its port; pairing is still required.",
      ) ?? Promise.resolve(true));
      if (!confirmed) return;
    }
    updateSettings({ tailcatEnabled: next });
  };
  return (
    <SettingsRow
      {...searchableSetting("tailcat")}
      description="Lets paired desktops, iPhones and iPads reach this computer from any network through Tailscale’s relays. Devices you already paired can use it as a fallback."
      status={managed ? <ManagedNotice>{managed}</ManagedNotice> : null}
      managed={
        !canWrite ? "This connection cannot change access settings." : enabled ? undefined : managed
      }
      control={
        <Switch
          checked={enabled}
          disabled={!canWrite || (!enabled && managed !== undefined)}
          onCheckedChange={(checked) => void change(Boolean(checked))}
          aria-label="Enable tailcat"
        />
      }
    >
      {statusDescription ? (
        <p
          className={
            status?.state === "not-installed" || status?.state === "disallowed"
              ? "mt-2 mb-2 text-xs text-destructive"
              : "mt-2 mb-2 text-xs text-muted-foreground"
          }
        >
          {statusDescription}
        </p>
      ) : null}
    </SettingsRow>
  );
}
