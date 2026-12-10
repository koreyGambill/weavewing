import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as HttpServerRequest from "effect/http/HttpServerRequest";

import type { AuthSessionId, ConnectionAttemptTransport } from "@weave/contracts";

import * as ConnectionAttempts from "../persistence/ConnectionAttempts.ts";
import { requestUrl } from "../requestUrl.ts";
import { deriveAuthClientMetadata } from "./utils.ts";

const MAX_ROUTE_LENGTH = 200;
const MAX_USER_AGENT_LENGTH = 300;

export interface ConnectionAttemptOutcome {
  readonly outcome: string;
  readonly status: number;
  readonly detail?: string | undefined;
  readonly sessionId?: AuthSessionId | undefined;
}

const SESSION_CAUSE_OUTCOMES: Readonly<Record<string, string>> = {
  SessionTokenExpiredError: "expired_session",
  WebSocketSessionExpiredError: "expired_session",
  WebSocketTokenExpiredError: "expired_ticket",
  SessionTokenRevokedError: "revoked_session",
  WebSocketSessionRevokedError: "revoked_session",
  UnknownSessionTokenError: "unknown_session",
  UnknownWebSocketSessionError: "unknown_session",
};

/**
 * Classifies a rejected credential from the error `EnvironmentAuth` raised. Only tags, server-authored
 * diagnostics and session ids are read; the credential itself never reaches this function.
 */
export function rejectedCredentialOutcome(error: {
  readonly _tag: string;
  readonly diagnostic?: string | undefined;
  readonly dpopFailureReason?: string | undefined;
  readonly cause?: unknown;
}): ConnectionAttemptOutcome {
  if (error._tag === "ServerAuthMissingCredentialError") {
    return { outcome: "missing_credential", status: 401 };
  }
  if (error._tag !== "ServerAuthInvalidCredentialError") {
    return { outcome: "server_error", status: 500, detail: error._tag };
  }
  const cause = error.cause;
  const causeTag =
    typeof cause === "object" && cause !== null && "_tag" in cause && typeof cause._tag === "string"
      ? cause._tag
      : undefined;
  const sessionId =
    typeof cause === "object" &&
    cause !== null &&
    "sessionId" in cause &&
    typeof cause.sessionId === "string"
      ? (cause.sessionId as AuthSessionId)
      : undefined;
  const outcome =
    (causeTag && SESSION_CAUSE_OUTCOMES[causeTag]) ??
    (error.dpopFailureReason ? "invalid_dpop_proof" : "invalid_credential");
  return {
    outcome,
    status: 401,
    detail: error.diagnostic ?? error.dpopFailureReason ?? causeTag,
    sessionId,
  };
}

const requestRoute = (request: HttpServerRequest.HttpServerRequest): string =>
  Option.match(requestUrl(request), {
    onSome: (url) => url.pathname,
    onNone: () => String(request.url ?? "").split("?")[0] ?? "",
  }).slice(0, MAX_ROUTE_LENGTH);

/**
 * Records one attempt. The row holds the request's method, path, peer address and user agent, never
 * its headers, query or body, so no token, cookie or proof is written. Recording never changes the
 * response: any failure, including a malformed request, is logged and dropped.
 */
export const recordConnectionAttempt = Effect.fn("recordConnectionAttempt")(
  function* (
    repository: ConnectionAttempts.ConnectionAttemptsRepository["Service"],
    request: HttpServerRequest.HttpServerRequest,
    transport: ConnectionAttemptTransport,
    attempt: ConnectionAttemptOutcome,
  ) {
    const client = deriveAuthClientMetadata({ request });
    const occurredAt = yield* DateTime.now;
    yield* repository.record({
      occurredAt,
      transport,
      method: String(request.method ?? "GET"),
      route: requestRoute(request),
      outcome: attempt.outcome,
      status: attempt.status,
      detail: attempt.detail ?? null,
      sessionId: attempt.sessionId ?? null,
      clientAddress: client.ipAddress ?? null,
      deviceType: client.deviceType,
      userAgent: client.userAgent?.slice(0, MAX_USER_AGENT_LENGTH) ?? null,
    });
  },
  Effect.catchCause((cause) =>
    Effect.logWarning("Could not record a connection attempt.", { cause }),
  ),
);
