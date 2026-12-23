import * as DateTime from "effect/DateTime";

import { resolveDesktopPairingUrl, resolveHostedPairingUrl } from "./pairingUrls";
import {
  buildTailcatPairingUrl,
  getPairingTailcatAddressFromUrl,
  getPairingTokenFromUrl,
  readPairingAppLink,
  setPairingTokenOnUrl,
} from "@weave/shared/remote";
import { createAdvertisedEndpoint } from "@weave/shared/advertisedEndpoint";
import { readHostedPairingRequest } from "../../hostedPairing";
import {
  type ServerClientSessionRecord,
  type ServerPairingLinkRecord,
} from "~/environments/primary";
import {
  type AdvertisedEndpoint,
  type AuthClientSession,
  MCP_PEER_LINK_SUBJECT_PREFIX,
  type AuthGrantScope,
  type AuthPairingLink,
  AuthTerminalOperateScope,
  AuthTerminalReadScope,
  type DesktopBridge,
  type DesktopServerExposureState,
  type DesktopSshEnvironmentTarget,
  type DesktopWslState,
  type EnvironmentId,
  type ServerAuthPolicy,
  type ServerDirectEndpoint,
  type ServerTailcatStatus,
} from "@weave/contracts";

export function serverPairingEndpoints(
  endpoints: ReadonlyArray<ServerDirectEndpoint>,
  desktopLocal: boolean,
): ReadonlyArray<AdvertisedEndpoint> {
  // A desktop's WSL backend reports its VM's own LAN address, which other devices cannot open.
  return endpoints
    .filter((endpoint) => !desktopLocal || endpoint.kind === "tailnet")
    .map((endpoint) => {
      const tailnet = endpoint.kind === "tailnet";
      return createAdvertisedEndpoint({
        id: `server:${endpoint.httpBaseUrl}`,
        label: tailnet ? "Tailscale" : "Local network",
        provider: {
          id: tailnet ? "tailscale" : "server",
          label: tailnet ? "Tailscale" : "Local network",
          kind: tailnet ? "private-network" : "core",
          isAddon: false,
        },
        httpBaseUrl: endpoint.httpBaseUrl,
        reachability: tailnet ? "private-network" : "lan",
        source: "server",
      });
    });
}

/** Keep terminal:read with terminal:operate to avoid creating unseen shells on every script run. */
export function togglePairingScopeSelection(
  current: ReadonlyArray<AuthGrantScope>,
  scope: AuthGrantScope,
  checked: boolean,
): ReadonlyArray<AuthGrantScope> {
  const without = (scopes: ReadonlyArray<AuthGrantScope>) =>
    scopes.filter((currentScope) => currentScope !== scope);
  if (!checked) {
    return scope === AuthTerminalReadScope
      ? without(current).filter((currentScope) => currentScope !== AuthTerminalOperateScope)
      : without(current);
  }
  const next = [...without(current), scope];
  return scope === AuthTerminalOperateScope && !next.includes(AuthTerminalReadScope)
    ? [...next, AuthTerminalReadScope]
    : next;
}

export function recentPeerLinkRevokeWarning(
  sessions: ReadonlyArray<ServerClientSessionRecord>,
  nowMs: number = Date.now(),
): string | undefined {
  const links = sessions.filter(
    (session) =>
      !session.current &&
      (session.subject.startsWith(MCP_PEER_LINK_SUBJECT_PREFIX) ||
        (session.subject === "mcp-client" &&
          // oxlint-disable-next-line weave/no-rpc-permission-bypass -- This client is auth metadata, not an RPC transport.
          /^(Linked environment|Weavewing) · /.test(session.client.label ?? ""))) &&
      session.lastConnectedAt !== null &&
      nowMs - Date.parse(session.lastConnectedAt) <= 5 * 60_000,
  );
  if (links.length === 0) return undefined;
  return (
    links
      .map((session) => {
        const name =
          // oxlint-disable-next-line weave/no-rpc-permission-bypass -- This client is auth metadata, not an RPC transport.
          session.client.label?.replace(/^(Linked environment|Weavewing) · /, "") ??
          "This environment";
        return `${name}'s link to this machine stops working.`;
      })
      .join(" ") + " Revoke access?"
  );
}

type WslEnableBridge = Pick<DesktopBridge, "setWslBackendEnabled" | "setWslDistro" | "setWslOnly">;

/** Never offer loopback URLs as QR targets; scanning devices would connect to themselves. */
export function isQrShareableEndpoint(endpoint: AdvertisedEndpoint): boolean {
  return endpoint.status !== "unavailable" && endpoint.reachability !== "loopback";
}

/** Run on the host to install tailcat; offered to copy wherever tailcat is reported missing. */
export const TAILCAT_INSTALL_COMMAND = "brew install tailcat";

/** What the tailcat row says under its switch; null while tailcat is off. */
export function describeTailcatStatus(
  enabled: boolean,
  status: ServerTailcatStatus | undefined,
): string | null {
  if (!enabled) return null;
  switch (status?.state) {
    case undefined:
    case "starting":
      return "Starting tailcat…";
    case "running":
      return "Running. Pairing links use it when you choose Anywhere, or when no other route is on.";
    case "not-installed":
      return `This build has no tailcat and none is on PATH. Install tailcat: ${TAILCAT_INSTALL_COMMAND}`;
    case "failed":
      return "tailcat stopped. Retrying…";
    case "disallowed":
      return "Your organization's policy does not allow remote clients, so tailcat stays off.";
  }
}

/** What the network access row says when no LAN or Tailscale address is shown as reachable. */
export function networkAccessWithoutEndpointDescription(
  state: Pick<DesktopServerExposureState, "endpointUrl">,
): string {
  return state.endpointUrl
    ? `Reachable at ${state.endpointUrl}`
    : "This computer has no network address yet. Devices can connect as soon as it joins a network, without a restart.";
}

/** Desktop skips Tailscale probing until network/Serve is enabled to avoid macOS prompts; absence then
 * means unchecked. */
export function missingTailscaleEndpointDescription(
  state: Pick<DesktopServerExposureState, "mode" | "tailscaleServeEnabled"> | null,
  detected = false,
): string {
  if (state && state.mode !== "network-accessible" && !state.tailscaleServeEnabled) {
    return detected
      ? "Tailscale is running on this computer, but nothing here listens on it yet. Turn on Allow remote devices to use its address and set up HTTPS."
      : "Turn on Allow remote devices to detect Tailscale.";
  }
  return "Start Tailscale to set up HTTPS access through MagicDNS.";
}

export function resolveTailscaleServeBaseUrl(
  endpoint: Pick<AdvertisedEndpoint, "httpBaseUrl"> | null,
  port: number,
  isPortValid: boolean,
): string | null {
  if (!endpoint) return null;
  if (!isPortValid) return endpoint.httpBaseUrl;
  try {
    const url = new URL(endpoint.httpBaseUrl);
    url.port = String(port);
    return url.toString().replace(/\/$/u, "");
  } catch {
    return endpoint.httpBaseUrl;
  }
}

export function isWslSettingsRowVisible(input: {
  readonly state: DesktopWslState | null;
  readonly error: string | null;
}): boolean {
  const { state, error } = input;
  return state ? state.available || state.enabled || state.wslOnly : error !== null;
}

/** Where a device connects from, which decides the address a pairing link carries. */
export type PairingVia = "lan" | "tailnet" | "tailcat" | "other";

export type QrEndpointOption = {
  readonly id: string;
  /** Stable per endpoint type, not unique; used only to match the saved default. */
  readonly preferenceKey: string;
  readonly qrShareable: boolean;
  /** Absent for an address only this machine can open. */
  readonly via?: PairingVia | undefined;
};

/**
 * The address a share panel opens on: the user's pick, then the route asked for, then the saved
 * default, then the first address another device can open. Tailcat is listed last, so it is the
 * fallback when no direct address is shareable.
 */
export function selectQrEndpointOption<T extends QrEndpointOption>(
  options: ReadonlyArray<T>,
  selectedId: string | null,
  defaultPreferenceKey: string | null,
  via: PairingVia | null = null,
): T | null {
  return (
    (selectedId !== null ? options.find((option) => option.id === selectedId) : undefined) ??
    (via !== null
      ? options.find((option) => option.qrShareable && option.via === via)
      : undefined) ??
    (defaultPreferenceKey !== null
      ? options.find(
          (option) => option.qrShareable && option.preferenceKey === defaultPreferenceKey,
        )
      : undefined) ??
    options.find((option) => option.qrShareable) ??
    options[0] ??
    null
  );
}

export interface RemoteAccessRouteState {
  readonly via: Exclude<PairingVia, "other">;
  readonly label: string;
  /** Whether a pairing link can carry an address for this route right now. */
  readonly on: boolean;
  readonly address: string | null;
}

/** The three routes into a server and whether each can carry a pairing link now. */
export function remoteAccessRouteStates(
  endpoints: ReadonlyArray<AdvertisedEndpoint>,
  tailcatEnabled: boolean,
  tailcat: ServerTailcatStatus | undefined,
): ReadonlyArray<RemoteAccessRouteState> {
  const addressFor = (via: PairingVia) =>
    endpoints.find(
      (endpoint) => isQrShareableEndpoint(endpoint) && endpointPairingVia(endpoint) === via,
    )?.httpBaseUrl ?? null;
  const lan = addressFor("lan");
  const tailnet = addressFor("tailnet");
  const tailcatOn = tailcatEnabled && tailcat?.state === "running" && tailcat.address !== undefined;
  return [
    { via: "lan", label: "Local network", on: lan !== null, address: lan },
    { via: "tailnet", label: "Tailscale", on: tailnet !== null, address: tailnet },
    { via: "tailcat", label: "Tailcat", on: tailcatOn, address: null },
  ];
}

const VIA_BY_REACHABILITY = {
  lan: "lan",
  "private-network": "tailnet",
  public: "other",
} as const;

/** The route kind an advertised address belongs to; none for loopback. */
function endpointPairingVia(endpoint: AdvertisedEndpoint): PairingVia | undefined {
  return endpoint.reachability === "loopback"
    ? undefined
    : VIA_BY_REACHABILITY[endpoint.reachability];
}

export async function applyWslEnableSelection(input: {
  readonly bridge: WslEnableBridge;
  readonly mode: "both" | "wsl-only";
  readonly nextDistro: string | null;
  readonly persistedDistro: string | null;
}): Promise<DesktopWslState> {
  const { bridge, mode, nextDistro, persistedDistro } = input;

  // Stage preferences before enabling; only the final call should relaunch WSL with the complete selection.
  await bridge.setWslOnly(mode === "wsl-only");
  if (persistedDistro !== nextDistro) {
    await bridge.setWslDistro(nextDistro);
  }
  return await bridge.setWslBackendEnabled(true);
}

const accessTimestampFormatter = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

export function formatAccessTimestamp(value: string): string {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return value;
  }
  return accessTimestampFormatter.format(parsed);
}

export function parseManualDesktopSshTarget(input: {
  readonly host: string;
  readonly username: string;
  readonly port: string;
}): DesktopSshEnvironmentTarget {
  const rawHost = input.host.trim();
  if (rawHost.length === 0) {
    throw new Error("SSH host or alias is required.");
  }

  let hostname = rawHost;
  let username = input.username.trim() || null;
  let port: number | null = null;

  const atIndex = hostname.lastIndexOf("@");
  if (atIndex > 0) {
    const inlineUsername = hostname.slice(0, atIndex).trim();
    hostname = hostname.slice(atIndex + 1).trim();
    if (!username && inlineUsername.length > 0) {
      username = inlineUsername;
    }
  }

  const bracketedHostMatch = /^\[([^\]]+)\](?::(\d+))?$/u.exec(hostname);
  if (bracketedHostMatch) {
    hostname = bracketedHostMatch[1]!.trim();
    if (bracketedHostMatch[2]) {
      port = Number.parseInt(bracketedHostMatch[2], 10);
    }
  } else {
    const colonSegments = hostname.split(":");
    if (colonSegments.length === 2 && /^\d+$/u.test(colonSegments[1] ?? "")) {
      hostname = colonSegments[0]!.trim();
      port = Number.parseInt(colonSegments[1]!, 10);
    }
  }

  const rawPort = input.port.trim();
  if (rawPort.length > 0) {
    port = /^\d+$/u.test(rawPort) ? Number.parseInt(rawPort, 10) : Number.NaN;
  }

  if (hostname.length === 0) {
    throw new Error("SSH host or alias is required.");
  }

  if (port !== null && (!Number.isInteger(port) || port <= 0 || port > 65_535)) {
    throw new Error("SSH port must be between 1 and 65535.");
  }

  return {
    alias: hostname,
    hostname,
    username,
    port,
  };
}

/** Reads a pairing link, also one wrapped in the `weave://pair` link that opens the installed app. */
export function parsePairingUrlFields(input: string): {
  readonly host: string;
  readonly pairingCode: string;
  readonly pairingUrl?: string;
} | null {
  const trimmed = readPairingAppLink(input.trim()) ?? input.trim();
  if (!trimmed) return null;

  try {
    const urlLikeInput =
      /^[a-zA-Z][a-zA-Z\d+.-]*:\/\//u.test(trimmed) || trimmed.startsWith("//")
        ? trimmed
        : `https://${trimmed}`;
    const url = new URL(
      urlLikeInput,
      trimmed.startsWith("//") ? window.location.origin : undefined,
    );
    const hostedPairingRequest = readHostedPairingRequest(url);
    if (hostedPairingRequest) {
      return {
        host: hostedPairingRequest.host,
        pairingCode: hostedPairingRequest.token,
      };
    }

    const pairingCode = getPairingTokenFromUrl(url);
    if (!pairingCode) return null;
    return {
      host: url.origin,
      pairingCode,
      ...(getPairingTailcatAddressFromUrl(url) === null ? {} : { pairingUrl: url.toString() }),
    };
  } catch {
    return null;
  }
}

export function parseRemotePairingFields(input: {
  readonly host: string;
  readonly pairingCode: string;
}): { readonly host: string; readonly pairingCode: string } | { readonly pairingUrl: string } {
  const parsedPairingUrl = parsePairingUrlFields(input.host);
  if (parsedPairingUrl?.pairingUrl !== undefined)
    return { pairingUrl: parsedPairingUrl.pairingUrl };
  if (parsedPairingUrl) return parsedPairingUrl;

  const host = input.host.trim();
  const pairingCode = input.pairingCode.trim();
  if (!host) {
    throw new Error("Enter a backend host.");
  }
  if (!pairingCode) {
    throw new Error("Enter a pairing code.");
  }
  return { host, pairingCode };
}

export function sortDesktopPairingLinks(links: ReadonlyArray<ServerPairingLinkRecord>) {
  return [...links].toSorted(
    (left, right) => new Date(right.createdAt).getTime() - new Date(left.createdAt).getTime(),
  );
}

export function toDesktopPairingLinkRecord(pairingLink: AuthPairingLink): ServerPairingLinkRecord {
  return {
    ...pairingLink,
    scopes: pairingLink.permissions ?? pairingLink.scopes,
    createdAt: DateTime.formatIso(pairingLink.createdAt),
    expiresAt: DateTime.formatIso(pairingLink.expiresAt),
  };
}

export function toDesktopClientSessionRecord(
  clientSession: AuthClientSession,
): ServerClientSessionRecord {
  return {
    ...clientSession,
    scopes: clientSession.permissions ?? clientSession.scopes,
    issuedAt: DateTime.formatIso(clientSession.issuedAt),
    expiresAt: DateTime.formatIso(clientSession.expiresAt),
    lastConnectedAt:
      clientSession.lastConnectedAt === null
        ? null
        : DateTime.formatIso(clientSession.lastConnectedAt),
  };
}

export function selectPairingEndpoint(
  endpoints: ReadonlyArray<AdvertisedEndpoint>,
  defaultEndpointKey?: string | null,
): AdvertisedEndpoint | null {
  const availableEndpoints = endpoints.filter((endpoint) => endpoint.status !== "unavailable");
  if (defaultEndpointKey) {
    const selectedEndpoint = availableEndpoints.find(
      (endpoint) => endpointDefaultPreferenceKey(endpoint) === defaultEndpointKey,
    );
    if (selectedEndpoint) {
      return selectedEndpoint;
    }
  }
  return (
    availableEndpoints.find((endpoint) => endpoint.isDefault) ??
    availableEndpoints.find((endpoint) => endpoint.reachability !== "loopback") ??
    availableEndpoints.find((endpoint) => endpoint.compatibility.hostedHttpsApp === "compatible") ??
    null
  );
}

/** Whether a pairing code sent to this endpoint is encrypted in transit: a private network or HTTPS. */
export function isProtectedPairingEndpoint(endpoint: AdvertisedEndpoint): boolean {
  return (
    endpoint.reachability === "private-network" ||
    new URL(endpoint.httpBaseUrl).protocol === "https:"
  );
}

/**
 * Picks the route a phone should use for another computer in a pairing invitation, from that
 * computer's own shareable routes. A protected route wins; plain local-network HTTP is the
 * fallback, so callers should say when they got one.
 */
export function selectPeerPairingEndpoint(
  endpoints: ReadonlyArray<AdvertisedEndpoint>,
): AdvertisedEndpoint | null {
  const shareable = endpoints.filter(isQrShareableEndpoint);
  return shareable.find(isProtectedPairingEndpoint) ?? shareable[0] ?? null;
}

/** A loopback server advertises a direct endpoint only once its Tailscale Serve URL answers. */
export function isServerNetworkAccessible(input: {
  readonly authPolicy: ServerAuthPolicy | null;
  readonly directEndpoints: ReadonlyArray<ServerDirectEndpoint> | undefined;
}): boolean {
  if (input.authPolicy === "remote-reachable") return true;
  return input.authPolicy === "loopback-browser" && (input.directEndpoints?.length ?? 0) > 0;
}

export function isTailscaleHttpsEndpoint(endpoint: AdvertisedEndpoint): boolean {
  return endpoint.id.startsWith("tailscale-magicdns:");
}

export function endpointDefaultPreferenceKey(endpoint: AdvertisedEndpoint): string {
  if (endpoint.id.startsWith("desktop-loopback:")) {
    return "desktop-core:loopback:http";
  }
  if (endpoint.id.startsWith("desktop-lan:")) {
    return "desktop-core:lan:http";
  }
  if (endpoint.id.startsWith("tailscale-ip:")) {
    return "tailscale:ip:http";
  }
  if (isTailscaleHttpsEndpoint(endpoint)) {
    return "tailscale:magicdns:https";
  }

  let scheme = "unknown";
  try {
    scheme = new URL(endpoint.httpBaseUrl).protocol.replace(/:$/u, "");
  } catch {}

  return `${endpoint.provider.id}:${endpoint.reachability}:${scheme}:${endpoint.label}`;
}

export function resolveAdvertisedEndpointPairingUrl(
  endpoint: AdvertisedEndpoint,
  credential: string,
): string {
  if (endpoint.compatibility.hostedHttpsApp === "compatible") {
    return (
      resolveHostedPairingUrl(endpoint.httpBaseUrl, credential) ??
      resolveDesktopPairingUrl(endpoint.httpBaseUrl, credential)
    );
  }
  return resolveDesktopPairingUrl(endpoint.httpBaseUrl, credential);
}

/** Builds direct pairing choices and a separate, opt-in Tailcat choice. */
export function pairingEndpointOptions(
  endpoints: ReadonlyArray<AdvertisedEndpoint>,
  credential: string,
  tailcatEnabled: boolean,
  tailcat: ServerTailcatStatus | undefined,
) {
  const direct = endpoints
    .filter((endpoint) => endpoint.status !== "unavailable")
    .map((endpoint) => {
      const url = resolveAdvertisedEndpointPairingUrl(endpoint, credential);
      return {
        id: endpoint.id,
        preferenceKey: endpointDefaultPreferenceKey(endpoint),
        label: endpoint.label,
        url,
        detail: endpointShareHint(endpoint, url),
        qrShareable: isQrShareableEndpoint(endpoint),
        via: endpointPairingVia(endpoint),
      };
    });
  const address = tailcatEnabled && tailcat?.state === "running" ? tailcat.address : undefined;
  const relay = {
    id: "tailcat",
    preferenceKey: "tailcat",
    label: "Tailcat (any network)",
    url: address === undefined ? null : buildTailcatPairingUrl(credential, address),
    detail: !tailcatEnabled
      ? "Tailcat is off."
      : tailcat?.state === "not-installed"
        ? "Tailcat is missing on the host."
        : tailcat?.state === "failed"
          ? "Tailcat stopped. The host is retrying."
          : tailcat?.state === "disallowed"
            ? "Disabled by your organization."
            : address === undefined
              ? "Waiting for Tailcat on the host."
              : "Desktop and iOS apps via Tailscale relays",
    qrShareable: address !== undefined,
    via: "tailcat" as const,
  };
  return { direct, relay };
}

export function resolveCurrentOriginPairingUrl(credential: string): string {
  const url = new URL("/pair", window.location.href);
  return setPairingTokenOnUrl(url, credential).toString();
}

export function isHostedAppPairingUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.pathname === "/pair" && url.searchParams.has("host");
  } catch {
    return false;
  }
}

function endpointShareHint(endpoint: AdvertisedEndpoint, url: string): string {
  if (isHostedAppPairingUrl(url)) {
    return "Opens the hosted app, no install needed";
  }
  switch (endpoint.reachability) {
    case "lan":
      return "Devices on the same network";
    case "private-network":
      return "Devices on your private network";
    case "public":
      return "Reachable from anywhere";
    case "loopback":
      return "Clients on this machine";
  }
}

/** An explicit choice while it is listed, else the primary, else a connected environment. */
export function resolveAccessEnvironmentId(input: {
  readonly primaryEnvironmentId: EnvironmentId | null;
  readonly environments: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly connected: boolean;
  }>;
  readonly selected: EnvironmentId | null;
}): EnvironmentId | null {
  const isListed = (environmentId: EnvironmentId | null) =>
    input.environments.some((environment) => environment.environmentId === environmentId);
  if (isListed(input.selected)) return input.selected;
  if (isListed(input.primaryEnvironmentId)) return input.primaryEnvironmentId;
  return (
    (input.environments.find((environment) => environment.connected) ?? input.environments[0])
      ?.environmentId ?? null
  );
}
