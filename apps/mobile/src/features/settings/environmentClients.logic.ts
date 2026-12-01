import {
  type AuthAccessStreamEvent,
  type AuthClientMetadataDeviceType,
  type AuthClientSession,
  EnvironmentAuthorizationError,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import type { AsyncResult } from "effect/reactivity";

/** Rows past this wait behind a "Show all" row, so a crowded server never builds one long list. */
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
  readonly expiry: string | null;
}

export type EnvironmentClientsView =
  | { readonly kind: "disconnected" }
  | { readonly kind: "checking" }
  | { readonly kind: "denied" }
  | { readonly kind: "loading" }
  | { readonly kind: "failed"; readonly retry: "session" | "clients" }
  | { readonly kind: "empty" }
  | { readonly kind: "list"; readonly rows: ReadonlyArray<EnvironmentClientRow> };

const isAuthorizationError = Schema.is(EnvironmentAuthorizationError);

/**
 * What the expanded section shows. Rows come only from a success while the environment is connected
 * and its session grants access reading, so a failure's retained snapshot never shows.
 */
export function environmentClientsView(input: {
  readonly connected: boolean;
  readonly canRead: boolean;
  readonly denied: boolean;
  readonly sessionFailed: boolean;
  readonly result: AsyncResult.AsyncResult<AuthAccessStreamEvent, unknown>;
  readonly nowMs: number;
}): EnvironmentClientsView {
  if (!input.connected) return { kind: "disconnected" };
  if (input.denied) return { kind: "denied" };
  if (!input.canRead)
    return input.sessionFailed ? { kind: "failed", retry: "session" } : { kind: "checking" };
  const { result } = input;
  if (result._tag === "Failure") {
    return isAuthorizationError(Cause.squash(result.cause))
      ? { kind: "denied" }
      : { kind: "failed", retry: "clients" };
  }
  if (result._tag !== "Success" || result.value.type !== "snapshot") return { kind: "loading" };
  const sessions = result.value.payload.clientSessions;
  if (sessions.length === 0) return { kind: "empty" };
  return {
    kind: "list",
    rows: sessions
      .toSorted(compareSessions)
      .map((session) => environmentClientRow(session, input.nowMs)),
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

function environmentClientRow(session: AuthClientSession, nowMs: number): EnvironmentClientRow {
  return {
    key: session.sessionId,
    label: clientLabel(session),
    current: session.current,
    connected: session.connected,
    lastConnectedAt:
      session.lastConnectedAt === null ? null : DateTime.formatIso(session.lastConnectedAt),
    expiry: expiryText(DateTime.toEpochMillis(session.expiresAt) - nowMs),
  };
}

const DEVICE_TYPE_NAMES: Record<AuthClientMetadataDeviceType, string | null> = {
  desktop: "Desktop",
  mobile: "Phone",
  tablet: "Tablet",
  bot: "Agent",
  unknown: null,
};

// Tailnet pairing names its credential after the caller's node name, or its address without one.
const TAILNET_LABEL = /^Tailnet: (.*)$/;
const LOOKS_LIKE_ADDRESS = /^[\d.]+$|:/;

function clientLabel(session: AuthClientSession): string {
  // oxlint-disable-next-line t3code/no-rpc-permission-bypass -- This client is auth metadata, not an RPC transport.
  const metadata = session.client;
  const tailnet = metadata.label?.match(TAILNET_LABEL);
  if (tailnet) {
    const name = tailnet[1]!.trim();
    return name.length > 0 && !LOOKS_LIKE_ADDRESS.test(name) ? name : "Tailscale device";
  }
  if (metadata.label) return metadata.label;
  const parts = [metadata.browser, metadata.os].filter((part): part is string => Boolean(part));
  if (parts.length > 0) return parts.join(" on ");
  return DEVICE_TYPE_NAMES[metadata.deviceType] ?? "Unnamed client";
}

function expiryText(remainingMs: number): string | null {
  if (remainingMs <= 0) return "Expired";
  if (remainingMs < DAY_MS) return "Expires within a day";
  const days = Math.floor(remainingMs / DAY_MS);
  if (days > EXPIRY_SHOWN_WITHIN_DAYS) return null;
  return `Expires in ${days} ${days === 1 ? "day" : "days"}`;
}
