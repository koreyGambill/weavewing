import {
  EnvironmentAuthInvalidError,
  EnvironmentClientOutOfDateError,
  EnvironmentTooManyAttemptsError,
} from "@weave/contracts";
import { describe, expect, it } from "@effect/vitest";

import { mapRemoteEnvironmentError } from "./errors.ts";
import {
  connectionNeedsPairing,
  connectionStatusText,
  presentConnectionState,
} from "./presentation.ts";
import { RemoteEnvironmentAuthFetchError, RemoteEnvironmentAuthTimeoutError } from "../rpc/http.ts";

describe("mapRemoteEnvironmentError", () => {
  it.each([
    new RemoteEnvironmentAuthFetchError({
      message: "Failed to fetch remote environment endpoint.",
      cause: new TypeError("Failed to fetch"),
    }),
    new RemoteEnvironmentAuthTimeoutError({
      requestUrl: "https://environment.example.test",
      timeoutMs: 10_000,
    }),
  ])("retries an endpoint that cannot be reached, blaming the host: $_tag", (error) => {
    expect(mapRemoteEnvironmentError(error)).toMatchObject({
      _tag: "ConnectionTransientError",
      detail: error.message,
      hop: "server",
    });
  });

  it.each([
    ["expired_credential", "session-expired"],
    ["revoked_credential", "access-removed"],
    ["invalid_credential", "authentication"],
    ["missing_credential", "authentication"],
  ] as const)("blocks a %s rejection as %s", (reason, blocked) => {
    expect(
      mapRemoteEnvironmentError(
        new EnvironmentAuthInvalidError({ code: "auth_invalid", reason, traceId: "trace-1" }),
      ),
    ).toMatchObject({ _tag: "ConnectionBlockedError", reason: blocked, hop: "server" });
  });

  it("says one second, not one seconds, in a too-many-attempts refusal", () => {
    expect(
      mapRemoteEnvironmentError(
        new EnvironmentTooManyAttemptsError({
          code: "too_many_attempts",
          retryAfterSeconds: 1,
          traceId: "trace-1",
        }),
      ).detail,
    ).toBe("Too many failed attempts from this device or network. Try again in 1 second.");
  });

  it("retries a too-many-attempts refusal no sooner than the host asked", () => {
    expect(
      mapRemoteEnvironmentError(
        new EnvironmentTooManyAttemptsError({
          code: "too_many_attempts",
          retryAfterSeconds: 30,
          traceId: "trace-1",
        }),
      ),
    ).toMatchObject({
      _tag: "ConnectionTransientError",
      reason: "too-many-attempts",
      retryAfterMs: 30_000,
      httpStatus: 429,
      detail: "Too many failed attempts from this device or network. Try again in 30 seconds.",
    });
  });

  it.each([
    ["expired_credential", "session-expired", "Session expired"],
    ["revoked_credential", "access-removed", "Access removed"],
  ] as const)("shows a %s refusal as its own state that needs pairing", (reason, phase, text) => {
    const connection = presentConnectionState({
      desired: true,
      network: "online",
      phase: "blocked",
      stage: null,
      attempt: 1,
      generation: 0,
      retryAt: null,
      lastFailure: mapRemoteEnvironmentError(
        new EnvironmentAuthInvalidError({
          code: "auth_invalid",
          reason,
          traceId: "trace-1",
        }),
      ),
    });
    expect(connection.phase).toBe(phase);
    expect(connectionStatusText(connection)).toBe(text);
    expect(connectionNeedsPairing(connection.phase)).toBe(true);
  });

  it("blocks a client the host refuses as out of date and shows it as unsupported", () => {
    const failure = mapRemoteEnvironmentError(
      new EnvironmentClientOutOfDateError({
        code: "client_out_of_date",
        minimumClientWireRevision: 2,
        traceId: "trace-1",
      }),
    );
    expect(failure).toMatchObject({
      _tag: "ConnectionBlockedError",
      reason: "client-out-of-date",
      detail: "This app is older than the server. Update it to connect.",
      httpStatus: 426,
    });
    const connection = presentConnectionState({
      desired: true,
      network: "online",
      phase: "blocked",
      stage: null,
      attempt: 1,
      generation: 0,
      retryAt: null,
      lastFailure: failure,
    });
    expect(connection).toMatchObject({
      phase: "unsupported",
      error: "This app is older than the server. Update it to connect.",
    });
  });
});
