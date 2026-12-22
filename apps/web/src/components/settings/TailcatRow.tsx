import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ServerTailcatStatus } from "@weave/contracts";

import { useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { requestConfirmDialog } from "~/confirmDialog";
import { shortcutLabelForCommand } from "~/keybindings";
import { primaryServerKeybindingsAtom } from "~/state/server";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { ManagedNotice } from "../ManagedPolicy";
import { SettingsRow } from "./settingsLayout";
import { searchableSetting } from "./settingsSearch";
import { describeTailcatStatus, TAILCAT_INSTALL_COMMAND } from "./ConnectionsSettings.logic";

/** Changes tailcat for an environment, confirming before it is turned on; false when declined. */
export function useTailcatChange(environmentId: EnvironmentId) {
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  return async (next: boolean) => {
    if (next) {
      const confirmed = await (requestConfirmDialog(
        "Turn on tailcat? Desktops and iPhones you pair can then reach this computer from any network through Tailscale's relays, with no tailnet. Anyone holding its tailcat address can reach its port; pairing is still required.",
      ) ?? Promise.resolve(true));
      if (!confirmed) return false;
    }
    updateSettings({ tailcatEnabled: next });
    return true;
  };
}

/** Where the copied install command goes, naming the key that opens the drop-down terminal. */
export function useTailcatInstallHint() {
  const shortcut = shortcutLabelForCommand(
    useAtomValue(primaryServerKeybindingsAtom),
    "terminal.dropdown",
  );
  return `Paste the install command into a terminal on that computer${
    shortcut ? `; ${shortcut} opens the drop-down terminal` : ""
  }. Tailcat starts a few seconds after it is installed.`;
}

/** Copies the command that installs tailcat, for pasting into a terminal on the host. */
export function CopyTailcatInstallButton() {
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  return (
    <Button
      type="button"
      size="xs"
      variant="outline"
      onClick={() => copyToClipboard(TAILCAT_INSTALL_COMMAND, undefined)}
    >
      {isCopied ? "Copied" : "Copy install command"}
    </Button>
  );
}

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
  const change = useTailcatChange(environmentId);
  const statusDescription = describeTailcatStatus(enabled, status);
  const installHint = useTailcatInstallHint();
  return (
    <SettingsRow
      {...searchableSetting("tailcat")}
      description="Lets paired desktops, iPhones and iPads reach this computer from any network through Tailscale’s relays. Devices you already paired can use it as a fallback. Android and browsers can’t use it."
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
      {enabled && status?.state === "not-installed" ? (
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <CopyTailcatInstallButton />
          <span className="text-xs text-muted-foreground">{installHint}</span>
        </div>
      ) : null}
    </SettingsRow>
  );
}
