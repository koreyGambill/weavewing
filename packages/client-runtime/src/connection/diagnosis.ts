import * as DateTime from "effect/DateTime";

import type {
  ConnectionAttemptError,
  ConnectionHop,
  ConnectionTarget,
  SupervisorConnectionState,
} from "./model.ts";
import { PRODUCT_NAME } from "../productName.ts";

export type ConnectionHopResult = "ok" | "failed" | "unchecked";

export interface ConnectionDiagnosisHop {
  readonly hop: ConnectionHop;
  readonly label: string;
  readonly result: ConnectionHopResult;
}

export interface ConnectionDiagnosis {
  /** Names the part that failed, e.g. "This device is offline". */
  readonly headline: string;
  readonly hops: ReadonlyArray<ConnectionDiagnosisHop>;
  readonly steps: ReadonlyArray<string>;
  readonly facts: ReadonlyArray<readonly [label: string, value: string]>;
}

export interface ConnectionDiagnosisInput {
  readonly hostLabel: string;
  readonly state: SupervisorConnectionState;
  readonly clientVersion?: string | undefined;
  readonly serverVersion?: string | null | undefined;
  readonly target?: ConnectionTarget | undefined;
}

interface Located {
  readonly hop: ConnectionHop;
  readonly cause: "offline" | "outdated" | "client-outdated" | null;
  /** The failure named no hop, so the hops before this one were never probed. */
  readonly guessed?: true;
}

function locate(input: ConnectionDiagnosisInput): Located | null {
  const failure = input.state.lastFailure;
  if (input.state.network === "offline" || input.state.phase === "offline") {
    return { hop: "device", cause: "offline" };
  }
  if (failure?._tag === "ConnectionBlockedError" && failure.serverUpdateRequired) {
    return { hop: "server", cause: "outdated" };
  }
  if (failure?.reason === "client-out-of-date") {
    return { hop: "device", cause: "client-outdated" };
  }
  if (failure === null) return null;
  if (failure.hop !== undefined) return { hop: failure.hop, cause: null };
  return { hop: "server", cause: null, guessed: true };
}

// The credential problem the host itself reported. A failure that names no hop, such as
// a cancelled SSH setup, never reached the host, so pairing again would not help it.
function rejected(located: Located, failure: ConnectionAttemptError | null) {
  if (located.guessed) return null;
  return failure?.reason === "authentication" ||
    failure?.reason === "permission" ||
    failure?.reason === "session-expired" ||
    failure?.reason === "access-removed"
    ? failure.reason
    : null;
}

function retryAfterSeconds(failure: ConnectionAttemptError | null): number | null {
  return failure?._tag === "ConnectionTransientError" &&
    failure.reason === "too-many-attempts" &&
    failure.retryAfterMs !== undefined
    ? Math.ceil(failure.retryAfterMs / 1_000)
    : null;
}

function headline(host: string, located: Located, failure: ConnectionAttemptError | null): string {
  if (located.cause === null && retryAfterSeconds(failure) !== null) {
    return "Too many failed attempts from this device or network";
  }
  switch (located.cause) {
    case "offline":
      return "This device is offline";
    case "outdated":
      return `${host} runs an older version of ${PRODUCT_NAME}`;
    case "client-outdated":
      return "This app is older than the server";
    case null:
      break;
  }
  switch (located.hop) {
    case "device":
      return "This device could not prepare the connection";
    case "server":
      switch (rejected(located, failure)) {
        case "session-expired":
          return `This device's session on ${host} expired`;
        case "access-removed":
          return `This device's access to ${host} was removed`;
        case "authentication":
        case "permission":
          return `${PRODUCT_NAME} on ${host} did not accept this device`;
        case null:
          return `${PRODUCT_NAME} on ${host} did not answer`;
      }
  }
}

// A direct link that gets no answer cannot tell an app that is not running from one listening
// only on its own computer, so both are named. An SSH route reaches that computer's loopback.
function unansweredDirectLink(
  target: ConnectionTarget | undefined,
  failure: ConnectionAttemptError | null,
): boolean {
  return (
    target?._tag === "BearerConnectionTarget" &&
    failure?._tag === "ConnectionTransientError" &&
    (failure.reason === "network" || failure.reason === "timeout")
  );
}

function steps(
  host: string,
  located: Located,
  failure: ConnectionAttemptError | null,
  target: ConnectionTarget | undefined,
): string[] {
  const waitSeconds = retryAfterSeconds(failure);
  if (located.cause === null && waitSeconds !== null) {
    return [
      `Try again in ${waitSeconds} ${waitSeconds === 1 ? "second" : "seconds"}. ${PRODUCT_NAME} waits until then before it retries.`,
    ];
  }
  switch (located.cause) {
    case "offline":
      return [`Connect this device to the internet. ${PRODUCT_NAME} reconnects on its own.`];
    case "outdated":
      return [`Update ${PRODUCT_NAME} on ${host}.`];
    case "client-outdated":
      return [`Update ${PRODUCT_NAME} on this device to connect.`];
    case null:
      break;
  }
  switch (located.hop) {
    case "device":
      return [
        `Restart ${PRODUCT_NAME} on this device.`,
        `If it keeps failing, remove ${host} from this device and add it again.`,
      ];
    case "server":
      if (
        rejected(located, failure) === "authentication" ||
        rejected(located, failure) === "session-expired" ||
        rejected(located, failure) === "access-removed"
      ) {
        return [
          `Pair this device with ${host} again, using a new pairing link or code from ${PRODUCT_NAME} on ${host}.`,
          "If pairing again does not help, copy the diagnostics.",
        ];
      }
      if (rejected(located, failure) === "permission") {
        return [
          `Pair this device with ${host} again, using a new pairing link or code that grants the access you need.`,
          "If pairing again does not help, copy the diagnostics.",
        ];
      }
      return [
        `Make sure ${PRODUCT_NAME} is running on ${host}.`,
        ...(unansweredDirectLink(target, failure)
          ? [
              `If it is, ${PRODUCT_NAME} there may be listening only on ${host} itself. Turn on Allow remote devices in its Settings, then retry.`,
            ]
          : []),
        "Retry. If it keeps failing, copy the diagnostics.",
      ];
  }
}

const HOP_ORDER: ReadonlyArray<ConnectionHop> = ["device", "server"];

function hopLabel(hop: ConnectionHop, host: string): string {
  switch (hop) {
    case "device":
      return "This device";
    case "server":
      return `${PRODUCT_NAME} on ${host}`;
  }
}

/**
 * Turns a connection state into what failed, in order, and what to try. Returns
 * null when nothing has failed. Web and mobile render this same model.
 */
export function presentConnectionDiagnosis(
  input: ConnectionDiagnosisInput,
): ConnectionDiagnosis | null {
  const located = locate(input);
  if (located === null) return null;
  const host = input.hostLabel;
  const failure = input.state.lastFailure;
  const failedIndex = HOP_ORDER.indexOf(located.hop);
  const hops = HOP_ORDER.map((hop, index): ConnectionDiagnosisHop => ({
    hop,
    label: hopLabel(hop, host),
    result:
      index === failedIndex
        ? "failed"
        : index < failedIndex && located.guessed !== true
          ? "ok"
          : "unchecked",
  }));

  const facts: Array<readonly [string, string]> = [];
  const add = (label: string, value: string | number | null | undefined) => {
    if (value !== null && value !== undefined && value !== "") facts.push([label, String(value)]);
  };
  add("Cause", located.cause ?? failure?.reason);
  add("HTTP status", failure?.httpStatus);
  add("Attempts", input.state.attempt > 0 ? input.state.attempt : null);
  add(
    "Next retry",
    input.state.retryAt === null
      ? null
      : DateTime.formatIso(DateTime.makeUnsafe(input.state.retryAt)),
  );
  add("App version", input.clientVersion);
  add("Host version", input.serverVersion);
  add("Error", failure?.detail);
  add("Trace ID", failure?.traceId);

  return {
    headline: headline(host, located, failure),
    hops,
    steps: steps(host, located, failure, input.target),
    facts,
  };
}

const HOP_MARK = { ok: "ok", failed: "FAILED", unchecked: "not checked" } as const;

/** One plain-text block for bug reports. */
export function connectionDiagnosisText(hostLabel: string, diagnosis: ConnectionDiagnosis): string {
  return [
    `${PRODUCT_NAME} connection to ${hostLabel}: ${diagnosis.headline}`,
    "",
    ...diagnosis.hops.map((hop) => `${hop.label}: ${HOP_MARK[hop.result]}`),
    "",
    ...diagnosis.facts.map(([label, value]) => `${label}: ${value}`),
  ].join("\n");
}
