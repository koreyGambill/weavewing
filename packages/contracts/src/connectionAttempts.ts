import * as Schema from "effect/Schema";

import { AuthClientMetadataDeviceType } from "./auth.ts";
import { AuthSessionId, NonNegativeInt, PositiveInt } from "./baseSchemas.ts";

export const ConnectionAttemptTransport = Schema.Literals(["http", "websocket"]);
export type ConnectionAttemptTransport = typeof ConnectionAttemptTransport.Type;

/**
 * One HTTP or WebSocket authentication attempt the server saw, without any credential.
 *
 * `outcome` is an open code such as `connected`, `expired_session` or `protocol_incompatible`,
 * so an outcome added later never fails an older client's decode. `clientLabel` comes from the
 * attempt's session when the server could identify one.
 */
export const ConnectionAttempt = Schema.Struct({
  occurredAt: Schema.DateTimeUtcFromString,
  transport: ConnectionAttemptTransport,
  method: Schema.String,
  route: Schema.String,
  outcome: Schema.String,
  status: NonNegativeInt,
  detail: Schema.NullOr(Schema.String),
  sessionId: Schema.NullOr(AuthSessionId),
  clientLabel: Schema.NullOr(Schema.String),
  clientAddress: Schema.NullOr(Schema.String),
  deviceType: AuthClientMetadataDeviceType,
  userAgent: Schema.NullOr(Schema.String),
});
export type ConnectionAttempt = typeof ConnectionAttempt.Type;

export const ServerListConnectionAttemptsInput = Schema.Struct({
  limit: Schema.optionalKey(PositiveInt.check(Schema.isLessThanOrEqualTo(1_000))),
});
export type ServerListConnectionAttemptsInput = typeof ServerListConnectionAttemptsInput.Type;

/** Newest first. */
export const ServerListConnectionAttemptsResult = Schema.Struct({
  attempts: Schema.Array(ConnectionAttempt),
});
export type ServerListConnectionAttemptsResult = typeof ServerListConnectionAttemptsResult.Type;
