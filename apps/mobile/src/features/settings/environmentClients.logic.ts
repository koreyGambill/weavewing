import {
  type AuthClientMetadataDeviceType,
  type AuthClientSession,
  EnvironmentAuthorizationError,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import type { AsyncResult } from "effect/reactivity";

/** Show this many clients before offering to show the full list. */
export const CLIENT_ROW_LIMIT = 20;

const EXPIRY_SHOWN_WITHIN_DAYS = 14;
const DAY_MS = 86_400_000;

/** Only what the row shows; addresses, user agents, subjects, IDs and scopes never reach it. */
export interface EnvironmentClientRow {
  readonly key: string;
  readonly label: string;
  readonly current: boolean;
  readonly connected: boolean;
  /** ISO time of the last connection, or null when it never connected. */
  readonly lastConnectedAt: string | null;
  readonly expiresAtMs: number;
}

export type EnvironmentClientsView =
  | { readonly kind: "denied" }
  | { readonly kind: "loading" }
  | { readonly kind: "failed" }
  | { readonly kind: "empty" }
  | { readonly kind: "list"; readonly rows: ReadonlyArray<EnvironmentClientRow> };

const isAuthorizationError = Schema.is(EnvironmentAuthorizationError);

export function environmentClientsView(
  result: AsyncResult.AsyncResult<ReadonlyArray<AuthClientSession>, unknown>,
): EnvironmentClientsView {
  if (result._tag === "Failure") {
    return isAuthorizationError(Cause.squash(result.cause))
      ? { kind: "denied" }
      : { kind: "failed" };
  }
  if (result._tag !== "Success") return { kind: "loading" };
  const sessions = result.value;
  if (sessions.length === 0) return { kind: "empty" };
  return {
    kind: "list",
    rows: [...sessions].sort(compareSessions).map(environmentClientRow),
  };
}

function lastConnectedMs(session: AuthClientSession): number {
  return session.lastConnectedAt === null ? 0 : DateTime.toEpochMillis(session.lastConnectedAt);
}

function compareSessions(left: AuthClientSession, right: AuthClientSession): number {
  if (left.current !== right.current) return left.current ? -1 : 1;
  if (left.connected !== right.connected) return left.connected ? -1 : 1;
  return lastConnectedMs(right) - lastConnectedMs(left);
}

function environmentClientRow(session: AuthClientSession): EnvironmentClientRow {
  return {
    key: session.sessionId,
    label: clientLabel(session),
    current: session.current,
    connected: session.connected,
    lastConnectedAt:
      session.lastConnectedAt === null ? null : DateTime.formatIso(session.lastConnectedAt),
    expiresAtMs: DateTime.toEpochMillis(session.expiresAt),
  };
}

const DEVICE_TYPE_NAMES: Record<AuthClientMetadataDeviceType, string | null> = {
  desktop: "Desktop",
  mobile: "Phone",
  tablet: "Tablet",
  bot: "Agent",
  unknown: null,
};

const BROWSERS = new Set(["Chrome", "Edge", "Electron", "Firefox", "Opera", "Safari"]);
const OPERATING_SYSTEMS = new Set(["Android", "iOS", "Linux", "macOS", "Windows"]);

function clientLabel(session: AuthClientSession): string {
  // oxlint-disable-next-line t3code/no-rpc-permission-bypass -- This client is auth metadata, not an RPC transport.
  const metadata = session.client;
  // Client-supplied labels and platform names can contain private addresses or credentials.
  if (metadata.label?.startsWith("Tailnet: ")) return "Tailscale device";
  const platform = metadata.os && OPERATING_SYSTEMS.has(metadata.os) ? metadata.os : null;
  const name =
    metadata.browser && BROWSERS.has(metadata.browser)
      ? metadata.browser
      : DEVICE_TYPE_NAMES[metadata.deviceType];
  return name && platform ? `${name} on ${platform}` : (name ?? platform ?? "Unnamed client");
}

export function clientSessionExpiry(expiresAtMs: number, nowMs: number) {
  const remainingMs = expiresAtMs - nowMs;
  if (remainingMs <= 0) return { label: "Expired", nextChangeInMs: null };
  if (remainingMs < DAY_MS) {
    return { label: "Expires within a day", nextChangeInMs: remainingMs };
  }
  const days = Math.floor(remainingMs / DAY_MS);
  const shown = days <= EXPIRY_SHOWN_WITHIN_DAYS;
  return {
    label: shown ? `Expires in ${days} ${days === 1 ? "day" : "days"}` : null,
    nextChangeInMs: remainingMs - (shown ? days : EXPIRY_SHOWN_WITHIN_DAYS + 1) * DAY_MS + 1,
  };
}
