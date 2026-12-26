import type { EnvironmentId } from "@weave/contracts";
import type { RemoteEnvironmentAuthError } from "../authorization/remote.ts";
import {
  ConnectionBlockedError,
  type ConnectionAttemptError,
  ConnectionTransientError,
} from "./model.ts";

export function profileMissingError(connectionId: string): ConnectionBlockedError {
  return new ConnectionBlockedError({
    reason: "configuration",
    detail: `Connection profile ${connectionId} is unavailable.`,
    hop: "device",
  });
}

export function credentialMissingError(connectionId: string): ConnectionBlockedError {
  return new ConnectionBlockedError({
    reason: "authentication",
    detail: `Connection credential ${connectionId} is unavailable.`,
    hop: "device",
  });
}

export function environmentMismatchError(input: {
  readonly expected: EnvironmentId;
  readonly actual: EnvironmentId;
}): ConnectionBlockedError {
  return new ConnectionBlockedError({
    reason: "configuration",
    detail: `Connected environment ${input.actual} does not match ${input.expected}.`,
  });
}

export function mapRemoteEnvironmentError(
  error: RemoteEnvironmentAuthError,
): ConnectionAttemptError {
  switch (error._tag) {
    case "EnvironmentAuthInvalidError":
      return error.reason === "expired_credential"
        ? new ConnectionBlockedError({
            reason: "session-expired",
            detail: "This device's session expired. Pair this device again.",
            traceId: error.traceId,
            hop: "server",
          })
        : error.reason === "revoked_credential"
          ? new ConnectionBlockedError({
              reason: "access-removed",
              detail: "This device's access was removed. Pair it again with a new code.",
              traceId: error.traceId,
              hop: "server",
            })
          : new ConnectionBlockedError({
              reason: "authentication",
              detail: "The environment credential is invalid.",
              traceId: error.traceId,
              hop: "server",
            });
    case "EnvironmentTooManyAttemptsError":
      return new ConnectionTransientError({
        reason: "too-many-attempts",
        detail: error.message,
        retryAfterMs: error.retryAfterSeconds * 1_000,
        traceId: error.traceId,
        hop: "server",
        httpStatus: 429,
      });
    case "EnvironmentClientOutOfDateError":
      return new ConnectionBlockedError({
        reason: "client-out-of-date",
        detail: "This app is older than the server. Update it to connect.",
        traceId: error.traceId,
        hop: "server",
        httpStatus: 426,
      });
    case "EnvironmentScopeRequiredError":
    case "EnvironmentOperationForbiddenError":
      return new ConnectionBlockedError({
        reason: "permission",
        detail: "The environment credential does not grant the required access.",
        traceId: error.traceId,
        hop: "server",
      });
    case "EnvironmentRequestInvalidError":
      return new ConnectionBlockedError({
        reason: "configuration",
        detail: "The environment rejected the authentication request.",
        traceId: error.traceId,
        hop: "server",
      });
    case "EnvironmentResourceNotFoundError":
      return new ConnectionBlockedError({
        reason: "configuration",
        detail: "The environment endpoint could not be found.",
        traceId: error.traceId,
        hop: "server",
      });
    case "RemoteEnvironmentAuthTimeoutError":
      return new ConnectionTransientError({
        reason: "timeout",
        detail: error.message,
        hop: "server",
      });
    case "RemoteEnvironmentAuthFetchError":
      return new ConnectionTransientError({
        reason: "network",
        detail: error.message,
        hop: "server",
      });
    case "EnvironmentInternalError":
      return new ConnectionTransientError({
        reason: "remote-unavailable",
        detail: "The environment could not authorize the connection.",
        traceId: error.traceId,
        hop: "server",
      });
    case "RemoteEnvironmentAuthInvalidJsonError":
    case "RemoteEnvironmentAuthUndeclaredStatusError":
      return new ConnectionTransientError({
        reason: "remote-unavailable",
        detail: error.message,
        hop: "server",
      });
  }
}
