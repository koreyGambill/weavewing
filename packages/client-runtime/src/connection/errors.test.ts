import { EnvironmentAuthInvalidError } from "@weave/contracts";
import { describe, expect, it } from "@effect/vitest";

import { mapRemoteEnvironmentError } from "./errors.ts";
import { presentConnectionState, connectionStatusText } from "./presentation.ts";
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
    ["invalid_credential", "authentication"],
    ["missing_credential", "authentication"],
  ] as const)("blocks a %s rejection as %s", (reason, blocked) => {
    expect(
      mapRemoteEnvironmentError(
        new EnvironmentAuthInvalidError({ code: "auth_invalid", reason, traceId: "trace-1" }),
      ),
    ).toMatchObject({ _tag: "ConnectionBlockedError", reason: blocked, hop: "server" });
  });

  it("shows an expired session as its own state, apart from failed and unsupported", () => {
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
          reason: "expired_credential",
          traceId: "trace-1",
        }),
      ),
    });
    expect(connection.phase).toBe("session-expired");
    expect(connectionStatusText(connection)).toBe("Session expired");
  });
});
