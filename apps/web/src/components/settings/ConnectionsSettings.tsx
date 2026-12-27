import { useSearch } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import {
  AuthAccessReadScope,
  AuthAccessWriteScope,
  EnvironmentId,
  resolveEnvironmentMachineKind,
} from "@weave/contracts";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@weave/client-runtime/state/runtime";

import { distinctEnvironmentLabel } from "@weave/client-runtime/environment-labels";
import { useAccessEnvironment } from "./useAccessEnvironment";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { PrivacyDeviceRows, PrivacySettings } from "./PrivacySettings";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { Button } from "../ui/button";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { authEnvironment } from "~/state/auth";
import { useEnvironmentScope } from "~/state/session";
import { useEnvironmentQuery } from "~/state/query";
import { requestConfirmDialog } from "~/confirmDialog";
import { useAtomCommand } from "~/state/use-atom-command";
import {
  recentPeerLinkRevokeWarning,
  toDesktopClientSessionRecord,
} from "./ConnectionsSettings.logic";

/** Settings → Privacy: what leaves this app, and signing other sessions out. */
export function ConnectionsSettings() {
  return <AccessSettings />;
}

function AccessSettings() {
  // A link that names an environment, such as the MCP wizard's, opens the page on it. The
  // settings layout remounts this page when the link changes.
  const linkedEnvironmentId = useSearch({
    strict: false,
    select: (search) =>
      typeof search.machine === "string" ? EnvironmentId.make(search.machine) : null,
  });
  const [selectedEnvironmentId, setSelectedEnvironmentId] = useState(linkedEnvironmentId);
  const { candidates, environment: accessEnvironment } =
    useAccessEnvironment(selectedEnvironmentId);
  const accessEnvironmentId = accessEnvironment?.environmentId ?? null;
  const picker =
    candidates.length > 1 && accessEnvironmentId !== null ? (
      <div className="flex min-w-0 items-center gap-1.5 px-3 text-sm text-muted-foreground sm:px-4">
        <span className="shrink-0">Showing privacy for</span>
        <Select
          value={accessEnvironmentId}
          onValueChange={(next) => {
            if (next !== null) setSelectedEnvironmentId(next);
          }}
        >
          <SelectTrigger size="sm" className="w-auto max-w-72" aria-label="Environment">
            <SelectValue>
              {(value: EnvironmentId) => {
                const environment = candidates.find(
                  (candidate) => candidate.environmentId === value,
                );
                return environment ? distinctEnvironmentLabel(environment, candidates) : null;
              }}
            </SelectValue>
          </SelectTrigger>
          <SelectPopup alignItemWithTrigger={false}>
            {candidates.map((environment) => (
              <SelectItem
                hideIndicator
                key={environment.environmentId}
                value={environment.environmentId}
              >
                <span className="flex min-w-0 items-center gap-2">
                  <EnvironmentMachineIcon
                    aria-hidden
                    kind={resolveEnvironmentMachineKind(environment.serverConfig)}
                    className="size-3.5 shrink-0"
                  />
                  <span className="min-w-0 truncate">
                    {distinctEnvironmentLabel(environment, candidates)}
                  </span>
                  {environment.connection.phase !== "connected" ? (
                    <span className="shrink-0 text-xs text-muted-foreground">Offline</span>
                  ) : null}
                </span>
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </div>
    ) : null;
  // Keyed so pairing credentials and pending work never carry over to another environment.
  return (
    <ConnectionsSettingsContent
      key={accessEnvironmentId ?? "none"}
      accessEnvironmentId={accessEnvironmentId}
      accessEnvironmentPicker={picker}
    />
  );
}

function ConnectionsSettingsContent({
  accessEnvironmentId,
  accessEnvironmentPicker = null,
}: {
  readonly accessEnvironmentId: EnvironmentId | null;
  readonly accessEnvironmentPicker?: ReactNode;
}) {
  const canReadAccess = useEnvironmentScope(accessEnvironmentId, AuthAccessReadScope);
  const canWriteAccess = useEnvironmentScope(accessEnvironmentId, AuthAccessWriteScope);
  const authAccessChanges = useEnvironmentQuery(
    canReadAccess && accessEnvironmentId !== null
      ? authEnvironment.accessChanges({
          environmentId: accessEnvironmentId,
          input: null,
        })
      : null,
  );
  const revokeOtherClients = useAtomCommand(authEnvironment.revokeOtherClients, {
    reportFailure: false,
  });
  const [isRevokingOthers, setIsRevokingOthers] = useState(false);
  const otherClientSessions =
    authAccessChanges.data?.type === "snapshot"
      ? authAccessChanges.data.payload.clientSessions
          .filter((session) => !session.current)
          .map(toDesktopClientSessionRecord)
      : [];
  const revokeOthers = async () => {
    if (accessEnvironmentId === null) return;
    const warning = recentPeerLinkRevokeWarning(otherClientSessions);
    if (warning && !(await (requestConfirmDialog(warning, { variant: "destructive" }) ?? false))) {
      return;
    }
    setIsRevokingOthers(true);
    const result = await revokeOtherClients({ environmentId: accessEnvironmentId, input: null });
    setIsRevokingOthers(false);
    if (result._tag === "Success") {
      toastManager.add({
        type: "success",
        title: result.value === 1 ? "Signed out 1 other" : `Signed out ${result.value} others`,
      });
    } else if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Could not sign out the others",
          description: error instanceof Error ? error.message : String(error),
        }),
      );
    }
  };

  if (accessEnvironmentId === null) {
    return (
      <SettingsPageContainer>
        <SettingsSection title="Remote access">
          <SettingsRow
            title="No environment selected"
            description="Connect an environment to view its privacy settings."
          />
        </SettingsSection>
      </SettingsPageContainer>
    );
  }
  return (
    <SettingsPageContainer>
      {accessEnvironmentPicker}
      <SettingsSection title="Remote access">
        <PrivacyDeviceRows environmentId={accessEnvironmentId} />
        {canReadAccess && canWriteAccess ? (
          <SettingsRow
            title="Sign out everyone else"
            description="Revokes other signed-in sessions on this server. Revoke unused pairing links in Environments."
            control={
              <Button
                size="sm"
                variant="destructive-outline"
                disabled={isRevokingOthers || otherClientSessions.length === 0}
                onClick={() => void revokeOthers()}
              >
                {isRevokingOthers ? "Signing out…" : "Sign out…"}
              </Button>
            }
          />
        ) : null}
      </SettingsSection>
      <PrivacySettings environmentId={accessEnvironmentId} />
    </SettingsPageContainer>
  );
}
