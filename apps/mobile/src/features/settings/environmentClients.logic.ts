import {
  type AuthAccessSnapshot,
  AuthAccessWriteScope,
  type AuthClientMetadataDeviceType,
  type AuthClientSession,
  AuthDiagnosticsReadScope,
  AuthFilesystemReadScope,
  AuthGrantScope,
  AuthOrchestrationReadScope,
  type AuthPairingLink,
  AuthStandardClientScopes,
  AuthTerminalReadScope,
  EnvironmentAuthorizationError,
  type SessionGrantInput,
  sessionGrantsScope,
} from "@weave/contracts";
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
  /** The channels a Post to feeds sign-in or link may post to. */
  readonly feedChannels?: ReadonlyArray<string>;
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
    ...(session.feedChannels === undefined ? {} : { feedChannels: session.feedChannels }),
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
  // oxlint-disable-next-line weave/no-rpc-permission-bypass -- This client is auth metadata, not an RPC transport.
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

export function canSignOutOtherClients(snapshot: AuthAccessSnapshot): boolean {
  // Bulk revoke keeps only the bearer session that sends it.
  if (
    !snapshot.clientSessions.some(
      (session) => session.current && session.method === "bearer-access-token",
    )
  ) {
    return false;
  }
  return snapshot.clientSessions.some((session) => !session.current);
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

/** Link metadata for display. The ID is an internal key and never rendered. */
export interface EnvironmentPairingLinkRow {
  readonly key: string;
  readonly access: "Full access" | "View only" | "Custom access";
  /** ISO creation time. */
  readonly createdAt: string;
  readonly expiresAtMs: number;
}

function isOrdinaryPairingLink(link: AuthPairingLink): boolean {
  // Internal grants can arrive as live upserts; only one-time tokens are pairing links.
  return link.subject === "one-time-token";
}

export function isUnusedPairingLink(link: AuthPairingLink, nowMs: number): boolean {
  return isOrdinaryPairingLink(link) && DateTime.toEpochMillis(link.expiresAt) > nowMs;
}

/** Unused links newest first, as of `nowMs`. */
export function environmentPairingLinkRows(
  links: ReadonlyArray<AuthPairingLink>,
  nowMs: number,
): ReadonlyArray<EnvironmentPairingLinkRow> {
  return links
    .filter((link) => isUnusedPairingLink(link, nowMs))
    .sort(
      (left, right) =>
        DateTime.toEpochMillis(right.createdAt) - DateTime.toEpochMillis(left.createdAt),
    )
    .map((link) => ({
      key: link.id,
      access: pairingLinkAccess(link),
      createdAt: DateTime.formatIso(link.createdAt),
      expiresAtMs: DateTime.toEpochMillis(link.expiresAt),
    }));
}

function pairingLinkAccess(link: AuthPairingLink): EnvironmentPairingLinkRow["access"] {
  const grant = { authenticated: true, scopes: link.scopes, permissions: link.permissions };
  const grants = (scope: Parameters<typeof sessionGrantsScope>[1]) =>
    sessionGrantsScope(grant, scope);
  if (AuthStandardClientScopes.every(grants)) return "Full access";
  const viewOnly =
    grants(AuthOrchestrationReadScope) &&
    AuthGrantScope.literals.every((scope) => scope.endsWith(":read") || !grants(scope));
  return viewOnly ? "View only" : "Custom access";
}

/**
 * The latest link expiry at or before `nowMs`, or 0. Rows built as of this time match rows
 * built as of now, and the value changes only when a link expires.
 */
export function pairingLinksExpiredThrough(
  links: ReadonlyArray<AuthPairingLink>,
  nowMs: number,
): number {
  let latest = 0;
  for (const link of links) {
    if (!isOrdinaryPairingLink(link)) continue;
    const expiresAtMs = DateTime.toEpochMillis(link.expiresAt);
    if (expiresAtMs <= nowMs && expiresAtMs > latest) latest = expiresAtMs;
  }
  return latest;
}

/** Milliseconds until the next listed link expires, or null when none will. */
export function msUntilNextPairingLinkExpiry(
  links: ReadonlyArray<AuthPairingLink>,
  nowMs: number,
): number | null {
  let next: number | null = null;
  for (const link of links) {
    if (!isOrdinaryPairingLink(link)) continue;
    const remainingMs = DateTime.toEpochMillis(link.expiresAt) - nowMs;
    if (remainingMs > 0 && (next === null || remainingMs < next)) next = remainingMs;
  }
  return next;
}

export interface PairingCodeChoice {
  readonly access: "View only" | "Full access";
  readonly description: string;
  /** Sent as the code's exact scopes. */
  readonly scopes: ReadonlyArray<AuthGrantScope>;
}

const VIEW_ONLY_READS = [
  [AuthOrchestrationReadScope, "threads"],
  [AuthFilesystemReadScope, "files"],
  [AuthDiagnosticsReadScope, "diagnostics"],
  [AuthTerminalReadScope, "terminal output"],
] as const;

/**
 * The codes a settled session may issue, View only first. A code may carry only scopes the
 * session holds itself, so View only keeps the view set's delegatable part and needs
 * orchestration:read to be useful, and Full access needs every standard scope.
 */
export function pairingCodeChoices(
  grant: AsyncResult.AsyncResult<SessionGrantInput, unknown>,
): ReadonlyArray<PairingCodeChoice> {
  // A revalidating answer may still be the previous route's, so only a settled one counts.
  if (grant._tag !== "Success" || grant.waiting) return [];
  const session = grant.value;
  if (!session.authenticated || !sessionGrantsScope(session, AuthAccessWriteScope)) return [];
  // The server checks delegation against its own grant, which never expands legacy parents.
  const held = session.permissions ?? session.scopes ?? [];
  if (!held.includes(AuthOrchestrationReadScope)) return [];
  const viewReads = VIEW_ONLY_READS.filter(([scope]) => held.includes(scope));
  const choices: Array<PairingCodeChoice> = [
    {
      access: "View only",
      description: `Read ${joinWords(viewReads.map(([, label]) => label))}`,
      scopes: viewReads.map(([scope]) => scope),
    },
  ];
  if (AuthStandardClientScopes.every((scope) => held.includes(scope))) {
    choices.push({
      access: "Full access",
      description: "Everything, including running agents and managing access",
      scopes: [...AuthStandardClientScopes],
    });
  }
  return choices;
}

function joinWords(words: ReadonlyArray<string>): string {
  if (words.length <= 1) return words.join("");
  return `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
}

/** The same choice offered with the same scopes, so a changed grant sends nothing. */
export function samePairingCodeChoice(
  left: PairingCodeChoice | undefined,
  right: PairingCodeChoice,
): boolean {
  return (
    left !== undefined &&
    left.access === right.access &&
    left.scopes.length === right.scopes.length &&
    left.scopes.every((scope, index) => right.scopes[index] === scope)
  );
}

/** A host-clock expiry as this device's local date and time. */
export function localPairingExpiry(expiresAtMs: number, clockOffsetMs: number): string {
  return new Date(expiresAtMs - clockOffsetMs).toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}
