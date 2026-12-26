import {
  EnvironmentClientOutOfDateError,
  EnvironmentId,
  EnvironmentTooManyAttemptsError,
} from "@weave/contracts";
import { describe, expect, it } from "@effect/vitest";

import { connectionDiagnosisText, presentConnectionDiagnosis } from "./diagnosis.ts";
import { mapRemoteEnvironmentError } from "./errors.ts";
import {
  AVAILABLE_CONNECTION_STATE,
  BearerConnectionTarget,
  ConnectionBlockedError,
  type ConnectionAttemptError,
  type ConnectionTarget,
  SshConnectionTarget,
  type SupervisorConnectionState,
} from "./model.ts";
import { RemoteEnvironmentAuthFetchError } from "../rpc/http.ts";

const backoff = (lastFailure: ConnectionAttemptError): SupervisorConnectionState => ({
  ...AVAILABLE_CONNECTION_STATE,
  desired: true,
  network: "online",
  phase: "backoff",
  attempt: 3,
  lastFailure,
  retryAt: Date.UTC(2026, 9, 19, 12, 0, 30),
});

const diagnose = (state: SupervisorConnectionState) =>
  presentConnectionDiagnosis({ hostLabel: "Mac mini", state });

const results = (state: SupervisorConnectionState) =>
  diagnose(state)?.hops.map((hop) => `${hop.hop}:${hop.result}`);

describe("presentConnectionDiagnosis", () => {
  it("returns nothing while nothing has failed", () => {
    expect(diagnose(AVAILABLE_CONNECTION_STATE)).toBeNull();
  });

  it("blames the host when a request to it never arrives", () => {
    const failure = mapRemoteEnvironmentError(
      new RemoteEnvironmentAuthFetchError({ message: "Failed to fetch", cause: new TypeError() }),
    );
    expect(diagnose(backoff(failure))?.headline).toBe("Weavewing on Mac mini did not answer");
    expect(results(backoff(failure))).toEqual(["device:ok", "server:failed"]);
    expect(diagnose(backoff(failure))?.steps[0]).toBe(
      "Make sure Weavewing is running on Mac mini.",
    );

    const over = (target: ConnectionTarget) =>
      presentConnectionDiagnosis({ hostLabel: "Mac mini", state: backoff(failure), target })?.steps;
    const target = { environmentId: EnvironmentId.make("env-1"), label: "Mac mini" };
    expect(over(new BearerConnectionTarget({ ...target, connectionId: "c-1" }))).toContain(
      "If it is, Weavewing there may be listening only on Mac mini itself. Turn on Allow remote devices in its Settings, then retry.",
    );
    expect(over(new SshConnectionTarget({ ...target, connectionId: "c-1" }))).not.toContainEqual(
      expect.stringContaining("listening only"),
    );
  });

  it("reports this device as offline before any other hop", () => {
    const failure = mapRemoteEnvironmentError(
      new RemoteEnvironmentAuthFetchError({ message: "Failed to fetch", cause: new TypeError() }),
    );
    const state = { ...backoff(failure), network: "offline" as const };
    expect(diagnose(state)?.headline).toBe("This device is offline");
    expect(results(state)?.[0]).toBe("device:failed");
  });

  it("asks for a host update when the server is too old", () => {
    const failure = new ConnectionBlockedError({
      reason: "unsupported",
      detail: "Update the server to use this client.",
      serverUpdateRequired: true,
    });
    expect(diagnose(backoff(failure))?.headline).toBe(
      "Mac mini runs an older version of Weavewing",
    );
  });

  it("does not report hops as working when the failure names none", () => {
    const failure = new ConnectionBlockedError({
      reason: "authentication",
      detail: "The environment credential is invalid.",
    });
    expect(results(backoff(failure))).not.toContainEqual(expect.stringMatching(/:ok$/));
    // Nothing shows the host refused a credential, so pairing again is not the advice.
    expect(diagnose(backoff(failure))?.steps.join(" ")).not.toContain("Pair this device");
  });

  it("asks to pair again when the host rejects this device's credential", () => {
    const failure = new ConnectionBlockedError({
      reason: "authentication",
      detail: "The environment credential is invalid.",
      hop: "server",
    });
    const diagnosis = diagnose(backoff(failure));
    expect(diagnosis?.headline).toBe("Weavewing on Mac mini did not accept this device");
    expect(diagnosis?.steps).toEqual([
      "Pair this device with Mac mini again, using a new pairing link or code from Weavewing on Mac mini.",
      "If pairing again does not help, copy the diagnostics.",
    ]);
  });

  it("names an expired session and asks to pair again only when the host reported it", () => {
    const reported = new ConnectionBlockedError({
      reason: "session-expired",
      detail: "This device's session expired. Pair this device again.",
      hop: "server",
    });
    const diagnosis = diagnose(backoff(reported));
    expect(diagnosis?.headline).toBe("This device's session on Mac mini expired");
    expect(diagnosis?.steps).toEqual([
      "Pair this device with Mac mini again, using a new pairing link or code from Weavewing on Mac mini.",
      "If pairing again does not help, copy the diagnostics.",
    ]);
    expect(diagnosis?.facts).toContainEqual(["Cause", "session-expired"]);

    const removed = new ConnectionBlockedError({
      reason: "access-removed",
      detail: "This device's access was removed. Pair it again with a new code.",
      hop: "server",
    });
    expect(diagnose(backoff(removed))).toMatchObject({
      headline: "This device's access to Mac mini was removed",
      steps: diagnosis?.steps,
    });

    const unlocated = new ConnectionBlockedError({
      reason: "session-expired",
      detail: "This device's session expired. Pair this device again.",
    });
    expect(diagnose(backoff(unlocated))?.headline).toBe("Weavewing on Mac mini did not answer");
    expect(diagnose(backoff(unlocated))?.steps.join(" ")).not.toContain("Pair this device");
  });

  it("asks to update this app, not to pair again, when the host refuses it as out of date", () => {
    const failure = mapRemoteEnvironmentError(
      new EnvironmentClientOutOfDateError({
        code: "client_out_of_date",
        minimumClientWireRevision: 2,
        traceId: "trace-1",
      }),
    );
    const diagnosis = diagnose(backoff(failure));
    expect(diagnosis?.headline).toBe("This app is older than the server");
    expect(diagnosis?.steps).toEqual(["Update Weavewing on this device to connect."]);
    expect(results(backoff(failure))).toEqual(["device:failed", "server:unchecked"]);
    expect(diagnosis?.facts).toContainEqual([
      "Error",
      "This app is older than the server. Update it to connect.",
    ]);
  });

  it("asks to pair again with more access when the host refuses the credential's access", () => {
    const failure = new ConnectionBlockedError({
      reason: "permission",
      detail: "The environment credential does not grant the required access.",
      hop: "server",
    });
    expect(diagnose(backoff(failure))?.steps).toEqual([
      "Pair this device with Mac mini again, using a new pairing link or code that grants the access you need.",
      "If pairing again does not help, copy the diagnostics.",
    ]);
  });

  it("tells the user how long to wait when the host is holding off sign-in attempts", () => {
    const failure = mapRemoteEnvironmentError(
      new EnvironmentTooManyAttemptsError({
        code: "too_many_attempts",
        retryAfterSeconds: 42,
        traceId: "trace-1",
      }),
    );
    expect(diagnose(backoff(failure))).toMatchObject({
      headline: "Too many failed attempts from this device or network",
      steps: ["Try again in 42 seconds. Weavewing waits until then before it retries."],
    });
    expect(results(backoff(failure))).toEqual(["device:ok", "server:failed"]);
    const oneSecond = mapRemoteEnvironmentError(
      new EnvironmentTooManyAttemptsError({
        code: "too_many_attempts",
        retryAfterSeconds: 1,
        traceId: "trace-1",
      }),
    );
    expect(diagnose(backoff(oneSecond))?.steps[0]).toMatch(/^Try again in 1 second\. /);
  });

  it("renders a plain-text report for bug reports", () => {
    const failure = mapRemoteEnvironmentError(
      new RemoteEnvironmentAuthFetchError({ message: "Failed to fetch", cause: new TypeError() }),
    );
    const diagnosis = diagnose(backoff(failure))!;
    expect(connectionDiagnosisText("Mac mini", diagnosis)).toContain(
      "Weavewing on Mac mini: FAILED",
    );
  });
});
