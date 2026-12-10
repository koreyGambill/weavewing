import type * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";

import type { AuthSessionId } from "@weave/contracts";

import type { ConnectionAttemptRecord } from "../persistence/ConnectionAttempts.ts";
import { requestUrl } from "../requestUrl.ts";
import { WEBHOOK_ROUTE_PREFIX } from "../scheduledTasks/ScheduledTaskService.ts";
import * as SessionStore from "./SessionStore.ts";
import { deriveAuthClientMetadata } from "./utils.ts";

const MAX_ROUTE_LENGTH = 200;
const MAX_USER_AGENT_LENGTH = 300;
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/g;

export interface ConnectionAttemptOutcome {
  readonly outcome: string;
  readonly status: number;
  readonly detail?: string | undefined;
  readonly sessionId?: AuthSessionId | undefined;
}

const CAUSE_OUTCOMES: Readonly<Record<string, string>> = {
  SessionTokenExpiredError: "expired_session",
  WebSocketSessionExpiredError: "expired_session",
  WebSocketTokenExpiredError: "expired_ticket",
  SessionTokenRevokedError: "revoked_session",
  WebSocketSessionRevokedError: "revoked_session",
  UnknownSessionTokenError: "unknown_session",
  UnknownWebSocketSessionError: "unknown_session",
  UnknownBootstrapCredentialError: "unknown_pairing_code",
  ExpiredBootstrapCredentialError: "expired_pairing_code",
  UnavailableBootstrapCredentialError: "unavailable_pairing_code",
  BootstrapCredentialProofKeyMismatchError: "proof_key_mismatch",
};

const causeSessionId = (cause: unknown): AuthSessionId | undefined =>
  SessionStore.isSessionCredentialInvalidError(cause) && "sessionId" in cause
    ? cause.sessionId
    : undefined;

/**
 * Classifies a rejected credential from the error `EnvironmentAuth` raised. Only tags, server-authored
 * diagnostics and session ids are read; the credential itself never reaches this function.
 * Outcomes are keyed on error tags, so the order `SessionStore` checks a session in does not matter.
 */
export function rejectedCredentialOutcome(error: {
  readonly _tag: string;
  readonly diagnostic?: string | undefined;
  readonly dpopFailureReason?: string | undefined;
  readonly sessionId?: AuthSessionId | undefined;
  readonly cause?: unknown;
}): ConnectionAttemptOutcome {
  switch (error._tag) {
    case "ServerAuthMissingCredentialError":
      return { outcome: "missing_credential", status: 401 };
    case "ServerAuthScopeNotGrantedError":
      return { outcome: "scope_not_granted", status: 400 };
    case "ServerAuthInvalidScopeError":
      return { outcome: "invalid_scope", status: 400 };
    case "ServerAuthInvalidCredentialError":
      break;
    default:
      return { outcome: "server_error", status: 500, detail: error._tag };
  }
  const causeTag =
    typeof error.cause === "object" &&
    error.cause !== null &&
    "_tag" in error.cause &&
    typeof error.cause._tag === "string"
      ? error.cause._tag
      : undefined;
  return {
    outcome:
      (causeTag && CAUSE_OUTCOMES[causeTag]) ??
      (error.dpopFailureReason ? "invalid_dpop_proof" : "invalid_credential"),
    status: 401,
    detail: error.diagnostic ?? error.dpopFailureReason ?? causeTag,
    sessionId: error.sessionId ?? causeSessionId(error.cause),
  };
}

const clean = (value: string, maxLength: number) =>
  value.replace(CONTROL_CHARACTERS, "").slice(0, maxLength);

// Webhook URLs carry their secret in the path, so only the prefix may ever be stored.
const redactRoute = (pathname: string) =>
  pathname.startsWith(`${WEBHOOK_ROUTE_PREFIX}/`) ? `${WEBHOOK_ROUTE_PREFIX}/:redacted` : pathname;

/**
 * Builds the stored row for one attempt. It reads the method, path, peer address and user agent,
 * never headers that carry credentials, the query or the body, so no token, cookie, pairing code or
 * proof can be written.
 */
export const connectionAttemptRecord = (
  request: HttpServerRequest.HttpServerRequest,
  attempt: ConnectionAttemptOutcome,
  occurredAt: DateTime.Utc,
): ConnectionAttemptRecord => {
  const client = deriveAuthClientMetadata({ request });
  const pathname = Option.match(requestUrl(request), {
    onSome: (url) => url.pathname,
    onNone: () => String(request.url ?? "").split("?")[0] ?? "",
  });
  return {
    occurredAt,
    transport: request.headers.upgrade?.toLowerCase() === "websocket" ? "websocket" : "http",
    method: clean(String(request.method ?? "GET"), 16),
    route: clean(redactRoute(pathname), MAX_ROUTE_LENGTH),
    outcome: attempt.outcome,
    status: attempt.status,
    detail: attempt.detail ?? null,
    sessionId: attempt.sessionId ?? null,
    clientAddress: client.ipAddress ?? null,
    deviceType: client.deviceType,
    userAgent: client.userAgent ? clean(client.userAgent, MAX_USER_AGENT_LENGTH) : null,
  };
};
