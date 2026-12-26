import { useSearch } from "@tanstack/react-router";
import { useState } from "react";
import {
  AuthAccessWriteScope,
  type AdvertisedEndpoint,
  EnvironmentId,
  managedCapabilityDenial,
  resolveEnvironmentMachineKind,
} from "@weave/contracts";

import { useEnvironment } from "~/state/environments";
import { useEnvironmentScope, useEnvironmentSessionState } from "~/state/session";
import { useUiStateStore } from "~/uiStateStore";
import { EnvironmentMachineIcon } from "../../EnvironmentMachineIcon";
import { ManagedByOrganization, ManagedNotice } from "../../ManagedPolicy";
import { Badge } from "../../ui/badge";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../ui/select";
import { Switch } from "../../ui/switch";
import { AdvertisedEndpointListRow, NetworkAccessDescription } from "../AuthorizedClientsSettings";
import {
  endpointDefaultPreferenceKey,
  isServerNetworkAccessible,
  isTailscaleHttpsEndpoint,
  missingTailscaleEndpointDescription,
  networkAccessWithoutEndpointDescription,
  remoteAccessRouteStates,
  selectPairingEndpoint,
  serverPairingEndpoints,
} from "../ConnectionsSettings.logic";
import { SettingsRow, SettingsSection } from "../settingsLayout";
import { distinctEnvironmentLabel } from "@weave/client-runtime/environment-labels";
import { searchableSetting } from "../settingsSearch";
import { TailcatRow } from "../TailcatRow";
import { TailnetPairingRow } from "../TailnetPairingRow";
import { useAccessEnvironment } from "../useAccessEnvironment";
import { useDesktopRemoteAccess } from "./useDesktopRemoteAccess";

/**
 * Every way another device can reach a server, in one place: listening on the network,
 * Tailscale, Tailcat, and pairing from the tailnet. A link that names an environment opens the
 * section on it.
 */
export function RemoteAccessSection() {
  const linkedEnvironmentId = useSearch({
    strict: false,
    select: (search) =>
      typeof search.machine === "string" ? EnvironmentId.make(search.machine) : null,
  });
  const [selectedEnvironmentId, setSelectedEnvironmentId] = useState(linkedEnvironmentId);
  const { candidates, environment } = useAccessEnvironment(selectedEnvironmentId);
  if (environment === null) return null;
  const picker =
    candidates.length > 1 ? (
      <Select
        value={environment.environmentId}
        onValueChange={(next) => {
          if (next !== null) setSelectedEnvironmentId(next);
        }}
      >
        <SelectTrigger size="sm" className="w-auto max-w-72" aria-label="Remote access for">
          <SelectValue>
            {(value: EnvironmentId) => {
              const candidate = candidates.find((entry) => entry.environmentId === value);
              return candidate ? distinctEnvironmentLabel(candidate, candidates) : null;
            }}
          </SelectValue>
        </SelectTrigger>
        <SelectPopup alignItemWithTrigger={false}>
          {candidates.map((candidate) => (
            <SelectItem hideIndicator key={candidate.environmentId} value={candidate.environmentId}>
              <span className="flex min-w-0 items-center gap-2">
                <EnvironmentMachineIcon
                  aria-hidden
                  kind={resolveEnvironmentMachineKind(candidate.serverConfig)}
                  className="size-3.5 shrink-0"
                />
                <span className="min-w-0 truncate">
                  {distinctEnvironmentLabel(candidate, candidates)}
                </span>
                {candidate.connection.phase !== "connected" ? (
                  <span className="shrink-0 text-xs text-muted-foreground">Offline</span>
                ) : null}
              </span>
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
    ) : null;
  // Keyed so an expanded address list never carries over to another environment.
  return (
    <RemoteAccessRows
      key={environment.environmentId}
      environmentId={environment.environmentId}
      picker={picker}
    />
  );
}

function RemoteAccessRows({
  environmentId,
  picker,
}: {
  readonly environmentId: EnvironmentId;
  readonly picker: React.ReactNode;
}) {
  const desktop = useDesktopRemoteAccess();
  const environment = useEnvironment(environmentId);
  const serverConfig = environment?.serverConfig ?? null;
  const session = useEnvironmentSessionState(environmentId);
  const canWriteAccess = useEnvironmentScope(environmentId, AuthAccessWriteScope);
  const [expanded, setExpanded] = useState(false);
  const defaultEndpointKey = useUiStateStore((state) => state.defaultAdvertisedEndpointKey);
  const setDefaultEndpointKey = useUiStateStore((state) => state.setDefaultAdvertisedEndpointKey);
  const isPrimary = environmentId === desktop.primaryEnvironmentId;
  // The network and Tailscale HTTPS switches change the backend this desktop app spawned.
  const managesHere = desktop.manageable && isPrimary;
  const exposure = managesHere ? desktop.exposure : null;
  const networkOn = managesHere
    ? exposure?.mode === "network-accessible"
    : isServerNetworkAccessible({
        authPolicy: window.desktopBridge ? null : (session.data?.auth.policy ?? null),
        directEndpoints: serverConfig?.directEndpoints,
      });
  const tailscaleHttps = managesHere
    ? (desktop.endpoints.find(isTailscaleHttpsEndpoint) ?? null)
    : null;
  const networkEndpoints =
    managesHere && networkOn
      ? desktop.endpoints.filter((endpoint) => !isTailscaleHttpsEndpoint(endpoint))
      : [];
  const defaultNetworkEndpoint = selectPairingEndpoint(networkEndpoints, defaultEndpointKey);
  const defaultEndpoint =
    defaultNetworkEndpoint ??
    selectPairingEndpoint(tailscaleHttps ? [tailscaleHttps] : [], defaultEndpointKey);
  const defaultKey = defaultEndpoint ? endpointDefaultPreferenceKey(defaultEndpoint) : null;
  // Tailscale is seen on this computer even while nothing listens on it.
  const tailscaleDetected = desktop.endpoints.some(
    (endpoint) => endpoint.provider.id === "tailscale",
  );
  const routes = remoteAccessRouteStates(
    managesHere
      ? [...networkEndpoints, ...(tailscaleHttps ? [tailscaleHttps] : [])]
      : serverPairingEndpoints(serverConfig?.directEndpoints ?? [], false),
    serverConfig?.settings.tailcatEnabled === true,
    serverConfig?.tailcat,
  );
  const tailnetRouteOn = routes.some((route) => route.via === "tailnet" && route.on);
  const label = environment?.label ?? (window.desktopBridge ? "This machine" : "This server");

  return (
    <SettingsSection
      {...searchableSetting("remote-access")}
      icon={
        <EnvironmentMachineIcon
          aria-hidden
          kind={serverConfig ? resolveEnvironmentMachineKind(serverConfig) : "desktop"}
          className="size-4"
        />
      }
      headerAction={picker}
    >
      {serverConfig?.managedPolicy ? (
        <div className="px-3 py-2 sm:px-4">
          <ManagedByOrganization policy={serverConfig.managedPolicy} />
        </div>
      ) : null}
      <SettingsRow
        title="Other devices can reach it over"
        description={
          routes.some((route) => route.on)
            ? "Pairing links and QR codes use one of these routes."
            : "No route is on, so pairing links open only on this computer. Turn one on below."
        }
        control={
          <span className="flex flex-wrap justify-end gap-1.5">
            {routes.map((route) => (
              <Badge key={route.via} size="lg" variant={route.on ? "success" : "outline"}>
                {route.label}
                {route.on ? "" : " off"}
              </Badge>
            ))}
          </span>
        }
      />
      {managesHere ? (
        <>
          <SettingsRow
            {...searchableSetting("network-access")}
            description="Lets devices on your local network or tailnet reach this server over HTTP. Any app can use it: phones, browsers and desktops. Pair them to grant access."
            status={
              desktop.remoteClientsDenial ? (
                <ManagedNotice>{desktop.remoteClientsDenial}</ManagedNotice>
              ) : null
            }
            control={
              <Switch
                checked={networkOn}
                disabled={!exposure || desktop.isUpdatingExposure}
                onCheckedChange={(checked) => desktop.requestNetworkAccess(Boolean(checked))}
                aria-label="Allow remote devices"
              />
            }
            managed={networkOn ? undefined : desktop.remoteClientsDenial}
          >
            {desktop.error ? (
              <p className="mt-2 mb-2 text-xs text-destructive">{desktop.error}</p>
            ) : !exposure ? (
              <p className="mt-2 mb-2 text-xs text-muted-foreground">Loading…</p>
            ) : networkOn ? (
              <div className="mt-2 mb-2 text-xs text-muted-foreground">
                <NetworkAccessDescription
                  endpoint={defaultNetworkEndpoint}
                  hiddenEndpointCount={Math.max(networkEndpoints.length - 1, 0)}
                  expanded={expanded}
                  onToggleExpanded={() => setExpanded((open) => !open)}
                  fallback={networkAccessWithoutEndpointDescription(exposure)}
                />
                <p>Use a trusted network or a VPN for this address.</p>
              </div>
            ) : null}
          </SettingsRow>
          {expanded
            ? networkEndpoints.map((endpoint: AdvertisedEndpoint) => (
                <AdvertisedEndpointListRow
                  key={endpoint.id}
                  endpoint={endpoint}
                  isDefault={endpointDefaultPreferenceKey(endpoint) === defaultKey}
                  onSetDefault={(next) => setDefaultEndpointKey(endpointDefaultPreferenceKey(next))}
                  onSetupTailscaleServe={desktop.startTailscaleServeSetup}
                  onDisableTailscaleServe={desktop.startTailscaleServeDisable}
                  isUpdatingTailscaleServe={desktop.isUpdatingTailscaleServe}
                />
              ))
            : null}
          <SettingsRow
            {...searchableSetting("tailscale-https")}
            description="Publishes this computer at an HTTPS address that only devices on your tailnet can open. Any app can use it, including the hosted web app."
            status={
              desktop.tailscaleServeDenial ? (
                <ManagedNotice>{desktop.tailscaleServeDenial}</ManagedNotice>
              ) : null
            }
            control={
              tailscaleHttps ? (
                <Switch
                  checked={tailscaleHttps.status === "available"}
                  disabled={desktop.isUpdatingTailscaleServe}
                  onCheckedChange={(checked) => {
                    if (checked) desktop.startTailscaleServeSetup(tailscaleHttps);
                    else desktop.startTailscaleServeDisable();
                  }}
                  aria-label="Enable Tailscale HTTPS"
                />
              ) : null
            }
            managed={
              tailscaleHttps?.status === "available" ? undefined : desktop.tailscaleServeDenial
            }
          >
            {tailscaleHttps?.status === "available" || !desktop.tailscaleServeDenial ? (
              <p className="mt-2 mb-2 text-xs text-muted-foreground break-words">
                {tailscaleHttps?.status === "available"
                  ? tailscaleHttps.httpBaseUrl
                  : missingTailscaleEndpointDescription(exposure, tailscaleDetected)}
              </p>
            ) : null}
          </SettingsRow>
        </>
      ) : (
        <>
          {!window.desktopBridge || isPrimary ? (
            <SettingsRow
              {...searchableSetting("network-access")}
              description={
                window.desktopBridge
                  ? "This connection cannot view or change network exposure."
                  : "Change this where the server starts: weavewing serve --lan or WEAVE_LAN. Phones and computers can connect only after pairing."
              }
              status={
                desktop.remoteClientsDenial ? (
                  <ManagedNotice>{desktop.remoteClientsDenial}</ManagedNotice>
                ) : null
              }
              control={<Switch checked={networkOn} disabled aria-label="Allow remote devices" />}
            />
          ) : null}
          <SettingsRow
            {...searchableSetting("tailscale-https")}
            description="Publishes an HTTPS address for devices on your tailnet. Configure Tailscale Serve on the host computer."
            status={
              desktop.remoteClientsDenial ? (
                <ManagedNotice>{desktop.remoteClientsDenial}</ManagedNotice>
              ) : null
            }
          />
        </>
      )}
      {serverConfig ? (
        <TailcatRow
          environmentId={environmentId}
          enabled={serverConfig.settings.tailcatEnabled}
          status={serverConfig.tailcat}
          managed={managedCapabilityDenial(serverConfig.managedPolicy, "tailcat")}
          canWrite={canWriteAccess}
        />
      ) : null}
      {serverConfig ? (
        <TailnetPairingRow
          environmentId={environmentId}
          environmentLabel={label}
          settings={serverConfig.settings.tailnetConnect}
          managed={managedCapabilityDenial(serverConfig.managedPolicy, "remoteClients")}
          privacy
          canWrite={canWriteAccess}
          routeNote={
            tailnetRouteOn
              ? undefined
              : "Needs a Tailscale address: no tailnet route into this server is on yet."
          }
        />
      ) : null}
      {desktop.dialogs}
    </SettingsSection>
  );
}
