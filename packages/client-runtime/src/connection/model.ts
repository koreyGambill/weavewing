import { EnvironmentId, type ExecutionEnvironmentDescriptor } from "@weave/contracts";
import type * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import * as Schema from "effect/Schema";

const ConnectionTargetBase = {
  environmentId: EnvironmentId,
  label: Schema.String,
};

export class PrimaryConnectionTarget extends Schema.TaggedClass<PrimaryConnectionTarget>()(
  "PrimaryConnectionTarget",
  {
    ...ConnectionTargetBase,
    httpBaseUrl: Schema.String,
    wsBaseUrl: Schema.String,
  },
) {}

export class BearerConnectionTarget extends Schema.TaggedClass<BearerConnectionTarget>()(
  "BearerConnectionTarget",
  {
    ...ConnectionTargetBase,
    connectionId: Schema.String,
  },
) {}

export class SshConnectionTarget extends Schema.TaggedClass<SshConnectionTarget>()(
  "SshConnectionTarget",
  {
    ...ConnectionTargetBase,
    connectionId: Schema.String,
  },
) {}

/** Reaches the environment through a local `tailcat forward` to its tailcat address. */
export class TailcatConnectionTarget extends Schema.TaggedClass<TailcatConnectionTarget>()(
  "TailcatConnectionTarget",
  {
    ...ConnectionTargetBase,
    connectionId: Schema.String,
  },
) {}

export const ConnectionTarget = Schema.Union([
  PrimaryConnectionTarget,
  BearerConnectionTarget,
  SshConnectionTarget,
  TailcatConnectionTarget,
]);
export type ConnectionTarget = typeof ConnectionTarget.Type;

export const PersistedConnectionTarget = Schema.Union([
  BearerConnectionTarget,
  SshConnectionTarget,
  TailcatConnectionTarget,
]);
export type PersistedConnectionTarget = typeof PersistedConnectionTarget.Type;

export type NetworkStatus = "unknown" | "offline" | "online";

export const ConnectionTransientReason = Schema.Literals([
  "network",
  "timeout",
  "transport",
  "endpoint-unavailable",
  "remote-unavailable",
  // The host has no server for this build and none is published to install.
  "release-unpublished",
  // The host is holding off sign-in attempts from this address after repeated failures.
  "too-many-attempts",
]);
export type ConnectionTransientReason = typeof ConnectionTransientReason.Type;

export const ConnectionBlockedReason = Schema.Literals([
  "authentication",
  // The environment signed this device's session and it has expired; pairing again restores it.
  "session-expired",
  // Someone removed this device's access there; only pairing with a new code restores it.
  "access-removed",
  "configuration",
  "permission",
  "unsupported",
  // The environment refused this client as older than the wire revision it accepts; only an app
  // update reconnects it.
  "client-out-of-date",
]);
export type ConnectionBlockedReason = typeof ConnectionBlockedReason.Type;

/** The environment refused this device's credential, so only new credentials can reconnect it. */
export function isCredentialRejectedReason(reason: string | undefined): boolean {
  return reason === "authentication" || reason === "session-expired" || reason === "access-removed";
}

/** A part of the path to an environment: this device, or the app on the host. */
export const ConnectionHop = Schema.Literals(["device", "server"]);
export type ConnectionHop = typeof ConnectionHop.Type;

/** Where a failure happened, when the code that saw it knows. See `presentConnectionDiagnosis`. */
const ConnectionFailureFields = {
  hop: Schema.optionalKey(ConnectionHop),
  httpStatus: Schema.optionalKey(Schema.Number),
};

export class ConnectionTransientError extends Schema.TaggedError<ConnectionTransientError>()(
  "ConnectionTransientError",
  {
    reason: ConnectionTransientReason,
    detail: Schema.String,
    traceId: Schema.optionalKey(Schema.String),
    /** The host asked for no retry sooner than this. */
    retryAfterMs: Schema.optionalKey(Schema.Number),
    ...ConnectionFailureFields,
  },
) {
  override get message(): string {
    return this.detail;
  }
}

export class ConnectionBlockedError extends Schema.TaggedError<ConnectionBlockedError>()(
  "ConnectionBlockedError",
  {
    reason: ConnectionBlockedReason,
    detail: Schema.String,
    traceId: Schema.optionalKey(Schema.String),
    ...ConnectionFailureFields,

    serverUpdateRequired: Schema.optionalKey(Schema.Boolean),
  },
) {
  override get message(): string {
    return this.detail;
  }
}

export type ConnectionAttemptError = ConnectionTransientError | ConnectionBlockedError;

export type PreparedHttpAuthorization =
  | {
      readonly _tag: "Bearer";
      readonly token: string;
      /** Runs before each request that sends `token` where a proof was expected instead. */
      readonly sending?: Effect.Effect<void>;
    }
  | {
      /** Signs in with proofs. `token` is the saved sign-in they are made with. */
      readonly _tag: "Proof";
      readonly token: string;
      /** Signs in what `client` sends to this environment. */
      readonly withSignIn: (client: HttpClient.HttpClient) => HttpClient.HttpClient;
      readonly withToken: (token: string) => Effect.Effect<PreparedHttpAuthorization>;
    };

export interface PreparedConnection {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly httpBaseUrl: string;
  readonly socketUrl: string;
  /** Runs once, right before the socket opens, on its final address. Adds the proof, if one opens it. */
  readonly signSocketUrl?: (address: string) => string;
  /** Run it when the socket closed before it opened, for whatever reason. The next one may differ. */
  readonly socketNotOpened?: Effect.Effect<void>;
  readonly httpAuthorization: PreparedHttpAuthorization | null;
  readonly target: ConnectionTarget;
  /** What the server said about itself while this connection was prepared. */
  readonly descriptor?: ExecutionEnvironmentDescriptor;
}

/**
 * Whether the open thread may be asked for before the configuration: the server named this
 * environment over HTTP, at the address the socket goes to. This decides timing, not trust.
 */
export function mayAskBeforeConfig(prepared: PreparedConnection): boolean {
  return (
    prepared.descriptor?.environmentId === prepared.target.environmentId &&
    new URL(prepared.socketUrl.replace(/^ws/, "http")).origin ===
      new URL(prepared.httpBaseUrl).origin
  );
}

export type SupervisorConnectionPhase =
  | "available"
  | "offline"
  | "connecting"
  | "backoff"
  | "connected"
  | "blocked";

export type ConnectionAttemptStage = "preparing" | "opening" | "synchronizing";

export interface SupervisorConnectionState {
  readonly desired: boolean;
  readonly network: NetworkStatus;
  readonly phase: SupervisorConnectionPhase;
  readonly stage: ConnectionAttemptStage | null;
  readonly attempt: number;
  readonly generation: number;
  readonly lastFailure: ConnectionAttemptError | null;
  readonly retryAt: number | null;
}

export type ConnectionProjectionPhase = "disconnected" | "synchronizing" | "ready";

export function connectionProjectionPhase(
  state: SupervisorConnectionState,
): ConnectionProjectionPhase {
  switch (state.phase) {
    case "connecting":
      return "synchronizing";
    case "connected":
      return "ready";
    case "available":
    case "offline":
    case "backoff":
    case "blocked":
      return "disconnected";
  }
}

export const AVAILABLE_CONNECTION_STATE: SupervisorConnectionState = Object.freeze({
  desired: false,
  network: "unknown",
  phase: "available",
  stage: null,
  attempt: 0,
  generation: 0,
  lastFailure: null,
  retryAt: null,
});
