import {
  AuthSessionId,
  AuthStandardClientScopes,
  AuthEnvironmentScopes,
  type AuthClientMetadata,
  type AuthClientSession,
  type AuthEnvironmentScope,
  AuthWebSocketTicketUse,
  RuntimeMode,
  type ServerAuthSessionMethod,
} from "@weave/contracts";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Option from "effect/Option";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as AuthSessions from "../persistence/AuthSessions.ts";
import * as PayloadSigner from "./PayloadSigner.ts";
import * as ServerSecretStore from "./ServerSecretStore.ts";
import {
  REUSABLE_DEV_SESSION_EXPIRES_AT,
  REUSABLE_DEV_SESSION_PREFIX,
  resolveReusableDevAuth,
} from "./ReusableDevAuth.ts";
import {
  base64UrlDecodeUtf8,
  base64UrlEncode,
  resolveLegacySessionCookieNames,
  resolveSessionCookieName,
} from "./utils.ts";

export interface IssuedSession {
  readonly sessionId: AuthSessionId;
  readonly token: string;
  readonly method: ServerAuthSessionMethod;
  readonly client: AuthClientMetadata;
  readonly expiresAt: DateTime.DateTime;
  readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
  readonly proofKeyThumbprint?: string;
}

export interface VerifiedSession {
  readonly sessionId: AuthSessionId;
  readonly token: string;
  readonly method: ServerAuthSessionMethod;
  readonly client: AuthClientMetadata;
  readonly expiresAt?: DateTime.DateTime;
  readonly subject: string;
  readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
  readonly proofKeyThumbprint?: string;
  readonly runtimeModeCeiling?: RuntimeMode;
  /** An MCP client that is another Weavewing environment's peer link. */
  readonly peerLink?: true;
  /** Read from the session's row on each use, so a change applies to its next request. */
  readonly feedChannels?: ReadonlyArray<string>;
}

/** What a short-lived ticket opens: a socket, or for `web` the ordinary web requests. */
const TicketAudience = Schema.Literals([...AuthWebSocketTicketUse.literals, "web"]);
type TicketAudience = typeof TicketAudience.Type;

export interface VerifiedWebSocketTicket extends VerifiedSession {
  readonly audience?: TicketAudience;
}

export type SessionCredentialChange =
  | {
      readonly type: "clientUpserted";
      readonly clientSession: AuthClientSession;
    }
  | {
      readonly type: "clientRemoved";
      readonly sessionId: AuthSessionId;
    };

export class MalformedSessionTokenError extends Schema.TaggedError<MalformedSessionTokenError>()(
  "MalformedSessionTokenError",
  {},
) {
  override get message(): string {
    return "Malformed session token.";
  }
}

export class InvalidSessionTokenSignatureError extends Schema.TaggedError<InvalidSessionTokenSignatureError>()(
  "InvalidSessionTokenSignatureError",
  {},
) {
  override get message(): string {
    return "Invalid session token signature.";
  }
}

export class InvalidSessionTokenPayloadError extends Schema.TaggedError<InvalidSessionTokenPayloadError>()(
  "InvalidSessionTokenPayloadError",
  {
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return "Invalid session token payload.";
  }
}

export class SessionTokenExpiredError extends Schema.TaggedError<SessionTokenExpiredError>()(
  "SessionTokenExpiredError",
  {
    sessionId: AuthSessionId,
    expiresAt: Schema.DateTimeUtc,
    observedAt: Schema.DateTimeUtc,
  },
) {
  override get message(): string {
    return "Session token expired.";
  }
}

/**
 * Live WebSockets one session may hold. A browser shares one session across its tabs, so this
 * leaves room for far more tabs than anyone keeps open.
 */
export const MAX_CONNECTIONS_PER_SESSION = 64;
/** Live WebSockets across every session: several browsers, phones and desktops at once. */
export const MAX_CONNECTIONS = 256;

/** The session, or the server, already holds as many live WebSockets as it may. */
export class SessionConnectionLimitError extends Schema.TaggedError<SessionConnectionLimitError>()(
  "SessionConnectionLimitError",
  {
    sessionId: AuthSessionId,
    limit: Schema.Literals(["session", "server"]),
  },
) {
  override get message(): string {
    return this.limit === "session"
      ? `This session already has ${MAX_CONNECTIONS_PER_SESSION} open connections.`
      : `The server already has ${MAX_CONNECTIONS} open connections.`;
  }
}

export class UnknownSessionTokenError extends Schema.TaggedError<UnknownSessionTokenError>()(
  "UnknownSessionTokenError",
  {
    sessionId: AuthSessionId,
  },
) {
  override get message(): string {
    return "Unknown session token.";
  }
}

export class SessionTokenRevokedError extends Schema.TaggedError<SessionTokenRevokedError>()(
  "SessionTokenRevokedError",
  {
    sessionId: AuthSessionId,
    revokedAt: Schema.DateTimeUtc,
    /** Set only when someone removed a session that still worked; see `accessRemoval`. */
    accessRemoved: Schema.optionalKey(Schema.Literal(true)),
  },
) {
  override get message(): string {
    return "Session token revoked.";
  }
}

export class InvalidSessionExpirationClaimError extends Schema.TaggedError<InvalidSessionExpirationClaimError>()(
  "InvalidSessionExpirationClaimError",
  {
    sessionId: AuthSessionId,
    expirationClaim: Schema.Number,
  },
) {
  override get message(): string {
    return "Invalid `exp` claim";
  }
}

export class MalformedWebSocketTokenError extends Schema.TaggedError<MalformedWebSocketTokenError>()(
  "MalformedWebSocketTokenError",
  {},
) {
  override get message(): string {
    return "Malformed websocket token.";
  }
}

export class InvalidWebSocketTokenSignatureError extends Schema.TaggedError<InvalidWebSocketTokenSignatureError>()(
  "InvalidWebSocketTokenSignatureError",
  {},
) {
  override get message(): string {
    return "Invalid websocket token signature.";
  }
}

export class InvalidWebSocketTokenPayloadError extends Schema.TaggedError<InvalidWebSocketTokenPayloadError>()(
  "InvalidWebSocketTokenPayloadError",
  {
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return "Invalid websocket token payload.";
  }
}

export class WebSocketTokenExpiredError extends Schema.TaggedError<WebSocketTokenExpiredError>()(
  "WebSocketTokenExpiredError",
  {
    sessionId: AuthSessionId,
    expiresAt: Schema.DateTimeUtc,
    observedAt: Schema.DateTimeUtc,
  },
) {
  override get message(): string {
    return "Websocket token expired.";
  }
}

export class UnknownWebSocketSessionError extends Schema.TaggedError<UnknownWebSocketSessionError>()(
  "UnknownWebSocketSessionError",
  {
    sessionId: AuthSessionId,
  },
) {
  override get message(): string {
    return "Unknown websocket session.";
  }
}

export class WebSocketSessionExpiredError extends Schema.TaggedError<WebSocketSessionExpiredError>()(
  "WebSocketSessionExpiredError",
  {
    sessionId: AuthSessionId,
    expiresAt: Schema.DateTimeUtc,
    observedAt: Schema.DateTimeUtc,
  },
) {
  override get message(): string {
    return "Websocket session expired.";
  }
}

export class WebSocketSessionRevokedError extends Schema.TaggedError<WebSocketSessionRevokedError>()(
  "WebSocketSessionRevokedError",
  {
    sessionId: AuthSessionId,
    revokedAt: Schema.DateTimeUtc,
    /** Set only when someone removed a session that still worked; see `accessRemoval`. */
    accessRemoved: Schema.optionalKey(Schema.Literal(true)),
  },
) {
  override get message(): string {
    return "Websocket session revoked.";
  }
}

export const SessionCredentialInvalidError = Schema.Union([
  MalformedSessionTokenError,
  InvalidSessionTokenSignatureError,
  InvalidSessionTokenPayloadError,
  SessionTokenExpiredError,
  UnknownSessionTokenError,
  SessionTokenRevokedError,
  InvalidSessionExpirationClaimError,
  MalformedWebSocketTokenError,
  InvalidWebSocketTokenSignatureError,
  InvalidWebSocketTokenPayloadError,
  WebSocketTokenExpiredError,
  UnknownWebSocketSessionError,
  WebSocketSessionExpiredError,
  WebSocketSessionRevokedError,
]);
export type SessionCredentialInvalidError = typeof SessionCredentialInvalidError.Type;
export const isSessionCredentialInvalidError = Schema.is(SessionCredentialInvalidError);

const sessionCredentialInternalErrorContext = {
  cause: Schema.Defect(),
};

export class SessionClaimsEncodingError extends Schema.TaggedError<SessionClaimsEncodingError>()(
  "SessionClaimsEncodingError",
  {
    sessionId: AuthSessionId,
    operation: Schema.Literals(["encode_session_claims", "encode_websocket_claims"]),
    ...sessionCredentialInternalErrorContext,
  },
) {
  override get message(): string {
    return "Failed to encode claims";
  }
}

export class SessionCredentialIssueError extends Schema.TaggedError<SessionCredentialIssueError>()(
  "SessionCredentialIssueError",
  {
    sessionId: Schema.optional(AuthSessionId),
    ...sessionCredentialInternalErrorContext,
  },
) {
  override get message(): string {
    return "Failed to issue session credential.";
  }
}

export class SessionCredentialVerificationError extends Schema.TaggedError<SessionCredentialVerificationError>()(
  "SessionCredentialVerificationError",
  {
    sessionId: AuthSessionId,
    ...sessionCredentialInternalErrorContext,
  },
) {
  override get message(): string {
    return "Failed to verify session credential.";
  }
}

export class WebSocketTokenIssueError extends Schema.TaggedError<WebSocketTokenIssueError>()(
  "WebSocketTokenIssueError",
  {
    sessionId: AuthSessionId,
    ...sessionCredentialInternalErrorContext,
  },
) {
  override get message(): string {
    return "Failed to issue websocket token.";
  }
}

export class WebSocketTokenVerificationError extends Schema.TaggedError<WebSocketTokenVerificationError>()(
  "WebSocketTokenVerificationError",
  {
    sessionId: AuthSessionId,
    ...sessionCredentialInternalErrorContext,
  },
) {
  override get message(): string {
    return "Failed to verify websocket token.";
  }
}

export class ActiveSessionsListError extends Schema.TaggedError<ActiveSessionsListError>()(
  "ActiveSessionsListError",
  {
    ...sessionCredentialInternalErrorContext,
  },
) {
  override get message(): string {
    return "Failed to list active sessions.";
  }
}

export class SessionRevocationError extends Schema.TaggedError<SessionRevocationError>()(
  "SessionRevocationError",
  {
    sessionId: AuthSessionId,
    ...sessionCredentialInternalErrorContext,
  },
) {
  override get message(): string {
    return "Failed to revoke session.";
  }
}

export class OtherSessionsRevocationError extends Schema.TaggedError<OtherSessionsRevocationError>()(
  "OtherSessionsRevocationError",
  {
    currentSessionId: AuthSessionId,
    ...sessionCredentialInternalErrorContext,
  },
) {
  override get message(): string {
    return "Failed to revoke other sessions.";
  }
}

export class ProofKeySessionsError extends Schema.TaggedError<ProofKeySessionsError>()(
  "ProofKeySessionsError",
  {
    operation: Schema.Literals(["lookup", "revoke"]),
    ...sessionCredentialInternalErrorContext,
  },
) {
  override get message(): string {
    return `Failed to ${this.operation} sessions by proof key.`;
  }
}

export class SessionFeedChannelsUpdateError extends Schema.TaggedError<SessionFeedChannelsUpdateError>()(
  "SessionFeedChannelsUpdateError",
  {
    sessionId: AuthSessionId,
    ...sessionCredentialInternalErrorContext,
  },
) {
  override get message(): string {
    return "Failed to change a session's feeds.";
  }
}

export const SessionCredentialInternalError = Schema.Union([
  SessionClaimsEncodingError,
  SessionCredentialIssueError,
  SessionCredentialVerificationError,
  WebSocketTokenIssueError,
  WebSocketTokenVerificationError,
  ActiveSessionsListError,
  SessionRevocationError,
  OtherSessionsRevocationError,
  ProofKeySessionsError,
  SessionFeedChannelsUpdateError,
]);
export type SessionCredentialInternalError = typeof SessionCredentialInternalError.Type;

export const SessionCredentialError = Schema.Union([
  SessionCredentialInvalidError,
  SessionCredentialInternalError,
]);
export type SessionCredentialError = typeof SessionCredentialError.Type;

export class SessionStore extends Context.Service<
  SessionStore,
  {
    readonly cookieName: string;
    readonly legacyCookieNames: ReadonlyArray<string>;
    readonly issue: (input?: {
      readonly ttl?: Duration.Duration;
      readonly subject?: string;
      readonly method?: ServerAuthSessionMethod;
      readonly scopes?: ReadonlyArray<AuthEnvironmentScope>;
      readonly client?: AuthClientMetadata;
      readonly proofKeyThumbprint?: string;
      readonly runtimeModeCeiling?: RuntimeMode;
      readonly peerLink?: boolean;
      /** The feeds a Post-to-feeds session may post to. */
      readonly feedChannels?: ReadonlyArray<string>;
      /** Each successful verify moves the expiry to then plus `ttl`, so only an idle session expires. */
      readonly extendsOnUse?: boolean;
      readonly replaceActiveForSubjectAndMethod?: boolean;
      readonly replaceSessionId?: AuthSessionId;
    }) => Effect.Effect<IssuedSession, SessionCredentialInternalError>;
    readonly verify: (token: string) => Effect.Effect<VerifiedSession, SessionCredentialError>;
    readonly issueWebSocketToken: (
      sessionId: AuthSessionId,
      input?: {
        readonly ttl?: Duration.Duration;
        readonly audience?: TicketAudience;
        readonly proofKeyThumbprint?: string;
      },
    ) => Effect.Effect<
      {
        readonly token: string;
        readonly expiresAt: DateTime.DateTime;
      },
      SessionCredentialInternalError
    >;
    readonly verifyWebSocketToken: (
      token: string,
    ) => Effect.Effect<VerifiedWebSocketTicket, SessionCredentialError>;
    readonly listActive: () => Effect.Effect<
      ReadonlyArray<AuthClientSession>,
      SessionCredentialInternalError
    >;
    readonly streamChanges: Stream.Stream<SessionCredentialChange>;
    /** Completes when a live socket's session is revoked or expires without a renewal for its DPoP key. */
    readonly awaitInvalidation: (
      sessionId: AuthSessionId,
      proofKeyThumbprint?: string,
    ) => Effect.Effect<void, SessionCredentialVerificationError>;
    readonly revoke: (
      sessionId: AuthSessionId,
    ) => Effect.Effect<boolean, SessionCredentialInternalError>;
    readonly revokeAllExcept: (
      sessionId: AuthSessionId,
    ) => Effect.Effect<number, SessionCredentialInternalError>;
    /** Replaces a Post-to-feeds session's feeds. False when no such active session exists. */
    readonly setFeedChannels: (
      sessionId: AuthSessionId,
      feedChannels: ReadonlyArray<string>,
    ) => Effect.Effect<boolean, SessionCredentialInternalError>;
    readonly proofKeyThumbprintOf: (
      sessionId: AuthSessionId,
    ) => Effect.Effect<Option.Option<string>, SessionCredentialInternalError>;
    /** Revokes every session bound to this DPoP key, so a device it belongs to is cut off now. */
    readonly revokeByProofKey: (
      proofKeyThumbprint: string,
    ) => Effect.Effect<number, SessionCredentialInternalError>;
    /** Counts a live WebSocket, refusing one past the session's or the server's limit. */
    readonly markConnected: (
      sessionId: AuthSessionId,
    ) => Effect.Effect<void, SessionConnectionLimitError>;
    readonly markDisconnected: (sessionId: AuthSessionId) => Effect.Effect<void, never>;
  }
>()("weave/auth/SessionStore") {}

export const SESSION_SIGNING_SECRET_NAME = "server-signing-key";
const DEFAULT_SESSION_TTL = Duration.days(30);
const DEFAULT_WEBSOCKET_TOKEN_TTL = Duration.minutes(5);
/** How far an extending session's expiry must move before a use writes it, so busy sessions write about once a day. */
const SESSION_EXTENSION_STEP = Duration.days(1);

const SessionClaims = Schema.Struct({
  v: Schema.Literals([1, 2]),
  kind: Schema.Literal("session"),
  sid: AuthSessionId,
  sub: Schema.String,
  scopes: AuthEnvironmentScopes,
  method: Schema.Literals(["browser-session-cookie", "bearer-access-token", "dpop-access-token"]),
  jkt: Schema.optionalKey(Schema.String),
  rtc: Schema.optionalKey(RuntimeMode),
  /** Signed, so a client cannot shed its peer link's limits. */
  plk: Schema.optionalKey(Schema.Literal(1)),
  iat: Schema.Number,
  exp: Schema.Number,
});
type SessionClaims = typeof SessionClaims.Type;

const WebSocketClaims = Schema.Struct({
  v: Schema.Literal(1),
  kind: Schema.Literal("websocket"),
  sid: AuthSessionId,
  aud: Schema.optionalKey(TicketAudience),
  jkt: Schema.optionalKey(Schema.String),
  iat: Schema.Number,
  exp: Schema.Number,
});
type WebSocketClaims = typeof WebSocketClaims.Type;

/**
 * The short form of a browser sign-in's cookie: its session id and a signature. The session's row
 * says the rest, and only a session this server issued to a browser may be named by one.
 */
const SHORT_COOKIE = /^b1\.([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.([\w-]+)$/;
/**
 * The purpose is signed along, so no other signature of this key fits. This one does fit its own
 * text as a long token or socket ticket; those sign base64url and refuse any colon first.
 */
const shortCookiePayload = (sessionId: AuthSessionId) => `browser-session:v1:${sessionId}`;

export const decodeSessionClaims = Schema.decodeUnknownEffect(Schema.fromJsonString(SessionClaims));
const decodeWebSocketClaims = Schema.decodeUnknownEffect(Schema.fromJsonString(WebSocketClaims));

function createDefaultClientMetadata(): AuthClientMetadata {
  return {
    deviceType: "unknown",
  };
}

function toClientMetadata(record: {
  readonly label: string | null;
  readonly ipAddress: string | null;
  readonly userAgent: string | null;
  readonly deviceType: AuthClientMetadata["deviceType"];
  readonly os: string | null;
  readonly browser: string | null;
}): AuthClientMetadata {
  return {
    ...(record.label ? { label: record.label } : {}),
    ...(record.ipAddress ? { ipAddress: record.ipAddress } : {}),
    ...(record.userAgent ? { userAgent: record.userAgent } : {}),
    deviceType: record.deviceType,
    ...(record.os ? { os: record.os } : {}),
    ...(record.browser ? { browser: record.browser } : {}),
  };
}

function toAuthClientSession(input: Omit<AuthClientSession, "current">): AuthClientSession {
  return {
    ...input,
    current: false,
  };
}

const make = Effect.gen(function* () {
  const random = yield* SecureRandom.SecureRandom;
  const serverConfig = yield* ServerConfig.ServerConfig;
  const serverEnvironment = yield* ServerEnvironment.ServerEnvironmentIdentity;
  const secretStore = yield* ServerSecretStore.ServerSecretStore;
  const authSessions = yield* AuthSessions.AuthSessionRepository;
  const signer = yield* PayloadSigner.fromSecret(
    yield* secretStore.getOrCreateRandom(SESSION_SIGNING_SECRET_NAME, 32),
  );
  const connectedSessionsRef = yield* Ref.make(new Map<AuthSessionId, number>());
  /** How many connections wait for each session's end: the main one, live pictures and speech. */
  const openConnections = new Map<AuthSessionId, number>();
  const changesPubSub = yield* PubSub.unbounded<SessionCredentialChange>();
  // Newest session per DPoP key. A live socket moves to it at expiry, so a
  // client that renews its short-lived token keeps its socket.
  const latestSessionByProofKey = new Map<string, AuthSessionId>();
  const cookieInput = {
    mode: serverConfig.mode,
    port: serverConfig.port,
    host: serverConfig.host,
    instanceKey: serverConfig.stateDir,
    environmentId: yield* serverEnvironment.getEnvironmentId,
    development: serverConfig.devUrl !== undefined,
  } as const;
  const cookieName = resolveSessionCookieName(cookieInput);
  const legacyCookieNames = resolveLegacySessionCookieNames(cookieInput);
  const devAuth = resolveReusableDevAuth(serverConfig);
  if (devAuth) {
    yield* authSessions
      .createIfAbsent({
        sessionId: devAuth.sessionId,
        subject: "reusable-dev-token",
        scopes: AuthStandardClientScopes,
        method: "browser-session-cookie",
        client: {
          label: "Reusable dev token",
          ipAddress: null,
          userAgent: null,
          deviceType: "unknown",
          os: null,
          browser: null,
        },
        issuedAt: yield* DateTime.now,
        expiresAt: REUSABLE_DEV_SESSION_EXPIRES_AT,
      })
      .pipe(
        Effect.mapError(
          (cause) => new SessionCredentialIssueError({ sessionId: devAuth.sessionId, cause }),
        ),
      );
  }

  const emitUpsert = (clientSession: AuthClientSession) =>
    PubSub.publish(changesPubSub, {
      type: "clientUpserted",
      clientSession,
    }).pipe(Effect.asVoid);

  const emitRemoved = (sessionId: AuthSessionId) =>
    PubSub.publish(changesPubSub, {
      type: "clientRemoved",
      sessionId,
    }).pipe(Effect.asVoid);

  const loadActiveSession = Effect.fn("SessionStore.loadActiveSession")(function* (
    sessionId: AuthSessionId,
  ) {
    const row = yield* authSessions.getById({ sessionId });
    if (Option.isNone(row) || row.value.revokedAt !== null) {
      return Option.none<AuthClientSession>();
    }

    const connectedSessions = yield* Ref.get(connectedSessionsRef);
    const connected = connectedSessions.has(row.value.sessionId);
    const now = yield* DateTime.now;
    if (!connected && row.value.expiresAt.epochMilliseconds <= now.epochMilliseconds) {
      return Option.none<AuthClientSession>();
    }
    return Option.some(
      toAuthClientSession({
        sessionId: row.value.sessionId,
        subject: row.value.subject,
        scopes: row.value.scopes,
        ...(row.value.feedChannels === null ? {} : { feedChannels: row.value.feedChannels }),
        method: row.value.method,
        client: toClientMetadata(row.value.client),
        issuedAt: row.value.issuedAt,
        expiresAt: row.value.expiresAt,
        lastConnectedAt: row.value.lastConnectedAt,
        connected,
      }),
    );
  });

  // A failure to record or publish never fails the connection it describes.
  const publishConnected = (sessionId: AuthSessionId, wasDisconnected: boolean) =>
    (wasDisconnected
      ? DateTime.now.pipe(
          Effect.flatMap((lastConnectedAt) =>
            authSessions.setLastConnectedAt({
              sessionId,
              lastConnectedAt,
            }),
          ),
        )
      : Effect.void
    ).pipe(
      Effect.flatMap(() => loadActiveSession(sessionId)),
      Effect.flatMap((session) =>
        Option.isSome(session) ? emitUpsert(session.value) : Effect.void,
      ),
      Effect.catchCause((cause) =>
        Effect.logError("Failed to publish connected-session auth update.").pipe(
          Effect.annotateLogs({
            sessionId,
            cause,
          }),
        ),
      ),
    );

  const markConnected: SessionStore["Service"]["markConnected"] = (sessionId) =>
    Ref.modify(
      connectedSessionsRef,
      (
        current,
      ): readonly [
        SessionConnectionLimitError["limit"] | "first" | "another",
        Map<AuthSessionId, number>,
      ] => {
        const held = current.get(sessionId) ?? 0;
        let total = 0;
        for (const count of current.values()) total += count;
        if (held >= MAX_CONNECTIONS_PER_SESSION) return ["session", current];
        if (total >= MAX_CONNECTIONS) return ["server", current];
        const next = new Map(current);
        next.set(sessionId, held + 1);
        return [held === 0 ? "first" : "another", next];
      },
    ).pipe(
      Effect.flatMap((admission) =>
        admission === "session" || admission === "server"
          ? Effect.fail(new SessionConnectionLimitError({ sessionId, limit: admission }))
          : publishConnected(sessionId, admission === "first"),
      ),
      Effect.withSpan("SessionStore.markConnected"),
    );

  const markDisconnected: SessionStore["Service"]["markDisconnected"] = (sessionId) =>
    Ref.update(connectedSessionsRef, (current) => {
      const next = new Map(current);
      const remaining = (next.get(sessionId) ?? 0) - 1;
      if (remaining > 0) {
        next.set(sessionId, remaining);
      } else {
        next.delete(sessionId);
      }
      return next;
    }).pipe(
      Effect.flatMap(() => loadActiveSession(sessionId)),
      Effect.flatMap((session) =>
        Option.isSome(session) ? emitUpsert(session.value) : emitRemoved(sessionId),
      ),
      Effect.catchCause((cause) =>
        Effect.logError("Failed to publish disconnected-session auth update.").pipe(
          Effect.annotateLogs({
            sessionId,
            cause,
          }),
        ),
      ),
      Effect.withSpan("SessionStore.markDisconnected"),
    );

  const encodeClaims = Schema.encodeEffect(Schema.fromJsonString(SessionClaims));
  const issue: SessionStore["Service"]["issue"] = Effect.fn("SessionStore.issue")(
    function* (input) {
      const sessionId = AuthSessionId.make(
        yield* random
          .uuidV4()
          .pipe(Effect.mapError((cause) => new SessionCredentialIssueError({ cause }))),
      );
      const issuedAt = yield* DateTime.now;
      const expiresAt = DateTime.add(issuedAt, {
        milliseconds: Duration.toMillis(input?.ttl ?? DEFAULT_SESSION_TTL),
      });
      const claims: SessionClaims = {
        v: 1,
        kind: "session",
        sid: sessionId,
        sub: input?.subject ?? "browser",
        scopes: input?.scopes ?? AuthStandardClientScopes,
        method: input?.method ?? "browser-session-cookie",
        ...(input?.proofKeyThumbprint ? { jkt: input.proofKeyThumbprint } : {}),
        ...(input?.runtimeModeCeiling ? { rtc: input.runtimeModeCeiling } : {}),
        ...(input?.peerLink === true ? { plk: 1 as const } : {}),
        iat: issuedAt.epochMilliseconds,
        exp: expiresAt.epochMilliseconds,
      };

      const encodedPayload = yield* encodeClaims(claims).pipe(
        Effect.map(base64UrlEncode),
        Effect.mapError(
          (cause) =>
            new SessionCredentialIssueError({
              sessionId,
              cause: new SessionClaimsEncodingError({
                sessionId,
                operation: "encode_session_claims",
                cause,
              }),
            }),
        ),
      );
      const signature = yield* signer.sign(encodedPayload);
      const client = input?.client ?? createDefaultClientMetadata();
      const sessionRecord = {
        sessionId,
        subject: claims.sub,
        scopes: claims.scopes,
        method: claims.method,
        client: {
          label: client.label ?? null,
          ipAddress: client.ipAddress ?? null,
          userAgent: client.userAgent ?? null,
          deviceType: client.deviceType,
          os: client.os ?? null,
          browser: client.browser ?? null,
        },
        issuedAt,
        expiresAt,
        ...(claims.jkt ? { proofKeyThumbprint: claims.jkt } : {}),
        ...(input?.extendsOnUse === true ? { extendsOnUse: true } : {}),
        ...(input?.feedChannels === undefined ? {} : { feedChannels: input.feedChannels }),
      } satisfies AuthSessions.CreateAuthSessionInput;
      const replacedSessionIds = yield* (
        input?.replaceSessionId !== undefined || input?.replaceActiveForSubjectAndMethod
          ? authSessions.createReplacingActive({
              session: sessionRecord,
              revokedAt: issuedAt,
              ...(input.replaceSessionId !== undefined
                ? { replaceSessionId: input.replaceSessionId }
                : {}),
            })
          : authSessions.create(sessionRecord).pipe(Effect.as([] as ReadonlyArray<AuthSessionId>))
      ).pipe(Effect.mapError((cause) => new SessionCredentialIssueError({ sessionId, cause })));
      if (claims.jkt) latestSessionByProofKey.set(claims.jkt, sessionId);
      if (replacedSessionIds.length > 0) {
        yield* Ref.update(connectedSessionsRef, (current) => {
          const next = new Map(current);
          for (const replacedSessionId of replacedSessionIds) {
            next.delete(replacedSessionId);
          }
          return next;
        });
        yield* Effect.forEach(replacedSessionIds, emitRemoved, {
          concurrency: "unbounded",
          discard: true,
        });
      }
      yield* emitUpsert(
        toAuthClientSession({
          sessionId,
          subject: claims.sub,
          scopes: claims.scopes,
          ...(input?.feedChannels === undefined ? {} : { feedChannels: input.feedChannels }),
          method: claims.method,
          client,
          issuedAt,
          expiresAt,
          lastConnectedAt: null,
          connected: false,
        }),
      );

      return {
        sessionId,
        token: `${encodedPayload}.${signature}`,
        method: claims.method,
        client,
        expiresAt: expiresAt,
        scopes: claims.scopes,
        ...(claims.jkt ? { proofKeyThumbprint: claims.jkt } : {}),
      } satisfies IssuedSession;
    },
  );

  /**
   * Whether a revoked session's device may be told that its access was removed. Not when the
   * session had already expired, as when signing out other clients sweeps up old ones, nor when a
   * new sign-in took its place. A failed lookup leaves it untold.
   */
  const accessRemoval = (
    session: Pick<AuthSessions.AuthSessionRecord, "sessionId" | "method" | "expiresAt">,
    revokedAt: DateTime.Utc,
  ): Effect.Effect<{ readonly accessRemoved?: true }> =>
    revokedAt.epochMilliseconds >= session.expiresAt.epochMilliseconds
      ? Effect.succeed({})
      : authSessions
          .wasReplaced({ sessionId: session.sessionId, method: session.method, revokedAt })
          .pipe(
            Effect.map((replaced) => (replaced ? {} : { accessRemoved: true as const })),
            Effect.catch((cause) =>
              Effect.logWarning("Could not tell a removed session from a replaced one.", {
                cause,
              }).pipe(Effect.as({})),
            ),
          );

  /** Verifies a browser session from its row alone, for an authentic token that holds no claims. */
  const verifyBrowserSessionRow = Effect.fn("SessionStore.verifyBrowserSessionRow")(function* (
    sessionId: AuthSessionId,
    token: string,
  ) {
    const row = yield* authSessions
      .getById({ sessionId })
      .pipe(
        Effect.mapError((cause) => new SessionCredentialVerificationError({ sessionId, cause })),
      );
    if (Option.isNone(row) || row.value.method !== "browser-session-cookie") {
      return yield* new UnknownSessionTokenError({ sessionId });
    }
    if (row.value.revokedAt !== null) {
      return yield* new SessionTokenRevokedError({
        sessionId,
        revokedAt: row.value.revokedAt,
        ...(yield* accessRemoval(row.value, row.value.revokedAt)),
      });
    }
    const observedAt = yield* DateTime.now;
    if (row.value.expiresAt.epochMilliseconds <= observedAt.epochMilliseconds) {
      return yield* new SessionTokenExpiredError({
        sessionId,
        expiresAt: row.value.expiresAt,
        observedAt,
      });
    }
    return {
      sessionId: row.value.sessionId,
      token,
      method: row.value.method,
      client: toClientMetadata(row.value.client),
      expiresAt: row.value.expiresAt,
      subject: row.value.subject,
      scopes: row.value.scopes,
      ...(row.value.feedChannels === null ? {} : { feedChannels: row.value.feedChannels }),
    } satisfies VerifiedSession;
  });

  const verify: SessionStore["Service"]["verify"] = Effect.fn("SessionStore.verify")(
    function* (token) {
      if (devAuth?.matches(token)) {
        return yield* verifyBrowserSessionRow(devAuth.sessionId, token);
      }
      const shortCookie = SHORT_COOKIE.exec(token);
      if (shortCookie) {
        const sessionId = AuthSessionId.make(shortCookie[1]!);
        if (!(yield* signer.verify(shortCookiePayload(sessionId), shortCookie[2]!))) {
          return yield* new InvalidSessionTokenSignatureError({});
        }
        return yield* verifyBrowserSessionRow(sessionId, token);
      }
      const [encodedPayload, signature] = token.split(".");
      if (!encodedPayload || !signature || encodedPayload.includes(":")) {
        return yield* new MalformedSessionTokenError({});
      }

      if (!(yield* signer.verify(encodedPayload, signature))) {
        return yield* new InvalidSessionTokenSignatureError({});
      }

      const claims = yield* decodeSessionClaims(base64UrlDecodeUtf8(encodedPayload)).pipe(
        Effect.mapError((cause) => new InvalidSessionTokenPayloadError({ cause })),
      );

      const observedAt = yield* DateTime.now;
      const claimedExpiresAt = DateTime.make(claims.exp);
      if (Option.isNone(claimedExpiresAt)) {
        return yield* new InvalidSessionExpirationClaimError({
          sessionId: claims.sid,
          expirationClaim: claims.exp,
        });
      }

      const row = yield* authSessions
        .getById({ sessionId: claims.sid })
        .pipe(
          Effect.mapError(
            (cause) => new SessionCredentialVerificationError({ sessionId: claims.sid, cause }),
          ),
        );
      // Clients are told about expiry, so it is checked last: a revoked or unknown session never reads as expired.
      if (Option.isNone(row)) {
        return yield* new UnknownSessionTokenError({ sessionId: claims.sid });
      }
      if (row.value.revokedAt !== null) {
        return yield* new SessionTokenRevokedError({
          sessionId: claims.sid,
          revokedAt: row.value.revokedAt,
          ...(yield* accessRemoval(row.value, row.value.revokedAt)),
        });
      }
      // An extending session's row carries its current expiry; the signed claim keeps the issued one.
      const extendsOnUse = row.value.extendsOnUse;
      let expiresAt = extendsOnUse ? row.value.expiresAt : claimedExpiresAt.value;
      if (expiresAt.epochMilliseconds <= observedAt.epochMilliseconds) {
        return yield* new SessionTokenExpiredError({
          sessionId: claims.sid,
          expiresAt,
          observedAt,
        });
      }

      let rowChanged = false;
      if (extendsOnUse) {
        const extendedExpiresAt = DateTime.add(observedAt, {
          milliseconds: claims.exp - claims.iat,
        });
        const onlyIfExpiresBefore = DateTime.subtract(extendedExpiresAt, {
          milliseconds: Duration.toMillis(SESSION_EXTENSION_STEP),
        });
        if (DateTime.isLessThan(expiresAt, onlyIfExpiresBefore)) {
          // The update rechecks revocation and expiry, so a revoke that lands first wins.
          const extended = yield* authSessions
            .extendExpiry({
              sessionId: claims.sid,
              expiresAt: extendedExpiresAt,
              observedAt,
              onlyIfExpiresBefore,
            })
            .pipe(
              Effect.catch((cause) =>
                Effect.logWarning("Failed to extend session expiry.", { cause }).pipe(
                  Effect.as(false),
                ),
              ),
            );
          if (extended) {
            expiresAt = extendedExpiresAt;
            rowChanged = true;
          }
        }
      }

      if (
        claims.method !== "browser-session-cookie" &&
        (row.value.lastConnectedAt === null ||
          observedAt.epochMilliseconds - row.value.lastConnectedAt.epochMilliseconds >= 60_000)
      ) {
        const recorded = yield* authSessions
          .setLastConnectedAt({
            sessionId: claims.sid,
            lastConnectedAt: observedAt,
            onlyIfBefore: DateTime.subtract(observedAt, { minutes: 1 }),
          })
          .pipe(
            Effect.as(true),
            Effect.catch((cause) =>
              Effect.logWarning("Failed to record session last use.", { cause }).pipe(
                Effect.as(false),
              ),
            ),
          );
        rowChanged ||= recorded;
      }

      if (rowChanged) {
        yield* loadActiveSession(claims.sid).pipe(
          Effect.flatMap((session) =>
            Option.isSome(session) ? emitUpsert(session.value) : Effect.void,
          ),
          Effect.catch((cause) => Effect.logWarning("Failed to publish session use.", { cause })),
        );
      }

      return {
        sessionId: claims.sid,
        token,
        method: claims.method,
        client: toClientMetadata(row.value.client),
        expiresAt,
        subject: claims.sub,
        scopes: row.value.scopes,
        ...(claims.jkt ? { proofKeyThumbprint: claims.jkt } : {}),
        ...(claims.rtc ? { runtimeModeCeiling: claims.rtc } : {}),
        ...(claims.plk === 1 ? { peerLink: true as const } : {}),
        ...(row.value.feedChannels === null ? {} : { feedChannels: row.value.feedChannels }),
      } satisfies VerifiedSession;
    },
  );

  const encodeWsClaims = Schema.encodeEffect(Schema.fromJsonString(WebSocketClaims));
  const issueWebSocketToken: SessionStore["Service"]["issueWebSocketToken"] = Effect.fn(
    "SessionStore.issueWebSocketToken",
  )(function* (sessionId, input) {
    const issuedAt = yield* DateTime.now;
    const expiresAt = DateTime.add(issuedAt, {
      milliseconds: Duration.toMillis(input?.ttl ?? DEFAULT_WEBSOCKET_TOKEN_TTL),
    });
    const claims: WebSocketClaims = {
      v: 1,
      kind: "websocket",
      sid: sessionId,
      ...(input?.audience ? { aud: input.audience } : {}),
      ...(input?.proofKeyThumbprint ? { jkt: input.proofKeyThumbprint } : {}),
      iat: issuedAt.epochMilliseconds,
      exp: expiresAt.epochMilliseconds,
    };
    const encodedPayload = yield* encodeWsClaims(claims).pipe(
      Effect.map(base64UrlEncode),
      Effect.mapError(
        (cause) =>
          new WebSocketTokenIssueError({
            sessionId,
            cause: new SessionClaimsEncodingError({
              sessionId,
              operation: "encode_websocket_claims",
              cause,
            }),
          }),
      ),
    );
    const signature = yield* signer.sign(encodedPayload);
    return {
      token: `${encodedPayload}.${signature}`,
      expiresAt,
    };
  });

  const verifyWebSocketToken: SessionStore["Service"]["verifyWebSocketToken"] = Effect.fn(
    "SessionStore.verifyWebSocketToken",
  )(function* (token) {
    const [encodedPayload, signature] = token.split(".");
    if (!encodedPayload || !signature || encodedPayload.includes(":")) {
      return yield* new MalformedWebSocketTokenError({});
    }

    if (!(yield* signer.verify(encodedPayload, signature))) {
      return yield* new InvalidWebSocketTokenSignatureError({});
    }

    const claims = yield* decodeWebSocketClaims(base64UrlDecodeUtf8(encodedPayload)).pipe(
      Effect.mapError((cause) => new InvalidWebSocketTokenPayloadError({ cause })),
    );
    if (claims.sid.startsWith(REUSABLE_DEV_SESSION_PREFIX) && claims.sid !== devAuth?.sessionId) {
      return yield* new UnknownWebSocketSessionError({ sessionId: claims.sid });
    }

    const observedAt = yield* DateTime.now;
    const expiresAt = DateTime.make(claims.exp);
    if (Option.isNone(expiresAt)) {
      return yield* new InvalidSessionExpirationClaimError({
        sessionId: claims.sid,
        expirationClaim: claims.exp,
      });
    }
    if (claims.exp <= observedAt.epochMilliseconds) {
      return yield* new WebSocketTokenExpiredError({
        sessionId: claims.sid,
        expiresAt: expiresAt.value,
        observedAt,
      });
    }

    const row = yield* authSessions
      .getById({ sessionId: claims.sid })
      .pipe(
        Effect.mapError(
          (cause) => new WebSocketTokenVerificationError({ sessionId: claims.sid, cause }),
        ),
      );
    if (Option.isNone(row)) {
      return yield* new UnknownWebSocketSessionError({ sessionId: claims.sid });
    }
    if (row.value.revokedAt !== null) {
      return yield* new WebSocketSessionRevokedError({
        sessionId: claims.sid,
        revokedAt: row.value.revokedAt,
        ...(yield* accessRemoval(row.value, row.value.revokedAt)),
      });
    }
    if (row.value.expiresAt.epochMilliseconds <= observedAt.epochMilliseconds) {
      return yield* new WebSocketSessionExpiredError({
        sessionId: claims.sid,
        expiresAt: row.value.expiresAt,
        observedAt,
      });
    }

    return {
      sessionId: row.value.sessionId,
      token,
      method: row.value.method,
      client: toClientMetadata(row.value.client),
      expiresAt: row.value.expiresAt,
      subject: row.value.subject,
      scopes: row.value.scopes,
      ...(claims.aud ? { audience: claims.aud } : {}),
      ...(claims.jkt ? { proofKeyThumbprint: claims.jkt } : {}),
    } satisfies VerifiedWebSocketTicket;
  });

  const listActive: SessionStore["Service"]["listActive"] = Effect.fn("SessionStore.listActive")(
    function* () {
      const now = yield* DateTime.now;
      const connectedSessions = yield* Ref.get(connectedSessionsRef);
      const rows = yield* authSessions.listActive({
        now,
        connectedSessionIds: Array.from(connectedSessions.keys()),
      });

      return rows.map((row) =>
        toAuthClientSession({
          sessionId: row.sessionId,
          subject: row.subject,
          scopes: row.scopes,
          ...(row.feedChannels === null ? {} : { feedChannels: row.feedChannels }),
          method: row.method,
          client: toClientMetadata(row.client),
          issuedAt: row.issuedAt,
          expiresAt: row.expiresAt,
          lastConnectedAt: row.lastConnectedAt,
          connected: connectedSessions.has(row.sessionId),
        }),
      );
    },
    Effect.mapError((cause) => new ActiveSessionsListError({ cause })),
  );

  const revoke: SessionStore["Service"]["revoke"] = Effect.fn("SessionStore.revoke")(
    function* (sessionId) {
      const revokedAt = yield* DateTime.now;
      const revoked = yield* authSessions
        .revoke({
          sessionId,
          revokedAt,
        })
        .pipe(Effect.mapError((cause) => new SessionRevocationError({ sessionId, cause })));
      yield* Ref.update(connectedSessionsRef, (current) => {
        const next = new Map(current);
        next.delete(sessionId);
        return next;
      });
      // Even when it was revoked before: another process may have done that in the database, and
      // the connections open here only end once they hear of it.
      yield* emitRemoved(sessionId);
      return revoked;
    },
  );

  const setFeedChannels: SessionStore["Service"]["setFeedChannels"] = Effect.fn(
    "SessionStore.setFeedChannels",
  )(function* (sessionId, feedChannels) {
    const changed = yield* authSessions
      .setFeedChannels({ sessionId, feedChannels, now: yield* DateTime.now })
      .pipe(Effect.mapError((cause) => new SessionFeedChannelsUpdateError({ sessionId, cause })));
    if (changed) {
      yield* loadActiveSession(sessionId).pipe(
        Effect.flatMap((session) =>
          Option.isSome(session) ? emitUpsert(session.value) : Effect.void,
        ),
        Effect.catch((cause) =>
          Effect.logWarning("Failed to publish a session's feeds.", { cause }),
        ),
      );
    }
    return changed;
  });

  const proofKeyThumbprintOf: SessionStore["Service"]["proofKeyThumbprintOf"] = (sessionId) =>
    authSessions
      .getProofKeyThumbprint({ sessionId })
      .pipe(Effect.mapError((cause) => new ProofKeySessionsError({ operation: "lookup", cause })));

  const revokeByProofKey: SessionStore["Service"]["revokeByProofKey"] = Effect.fn(
    "SessionStore.revokeByProofKey",
  )(function* (proofKeyThumbprint) {
    const revokedAt = yield* DateTime.now;
    const revokedSessionIds = yield* authSessions
      .revokeByProofKey({ proofKeyThumbprint, revokedAt })
      .pipe(Effect.mapError((cause) => new ProofKeySessionsError({ operation: "revoke", cause })));
    yield* Ref.update(connectedSessionsRef, (current) => {
      const next = new Map(current);
      for (const revokedSessionId of revokedSessionIds) next.delete(revokedSessionId);
      return next;
    });
    yield* Effect.forEach(revokedSessionIds, emitRemoved, { discard: true });
    return revokedSessionIds.length;
  });

  const revokeAllExcept: SessionStore["Service"]["revokeAllExcept"] = Effect.fn(
    "SessionStore.revokeAllExcept",
  )(function* (sessionId) {
    const revokedAt = yield* DateTime.now;
    const revokedSessionIds = yield* authSessions
      .revokeAllExcept({
        currentSessionId: sessionId,
        revokedAt,
      })
      .pipe(
        Effect.mapError(
          (cause) => new OtherSessionsRevocationError({ currentSessionId: sessionId, cause }),
        ),
      );
    // Also those with a connection here that another process had revoked in the database before.
    const ended = new Set([...revokedSessionIds, ...openConnections.keys()]);
    ended.delete(sessionId);
    yield* Ref.update(connectedSessionsRef, (current) => {
      const next = new Map(current);
      for (const endedSessionId of ended) next.delete(endedSessionId);
      return next;
    });
    yield* Effect.forEach(ended, emitRemoved, { concurrency: "unbounded", discard: true });
    return revokedSessionIds.length;
  });

  const awaitInvalidation = Effect.fn(function* (
    sessionId: AuthSessionId,
    proofKeyThumbprint?: string,
  ) {
    return yield* Effect.scoped(
      Effect.gen(function* () {
        // Subscribe before reading: revocation can race with the WebSocket upgrade.
        const subscription = yield* PubSub.subscribe(changesPubSub);
        yield* Effect.acquireRelease(
          Effect.sync(() =>
            openConnections.set(sessionId, (openConnections.get(sessionId) ?? 0) + 1),
          ),
          () =>
            Effect.sync(() => {
              const left = (openConnections.get(sessionId) ?? 1) - 1;
              if (left === 0) openConnections.delete(sessionId);
              else openConnections.set(sessionId, left);
            }),
        );
        const readRow = (id: AuthSessionId) =>
          authSessions
            .getById({ sessionId: id })
            .pipe(
              Effect.mapError(
                (cause) => new SessionCredentialVerificationError({ sessionId: id, cause }),
              ),
            );
        const original = yield* readRow(sessionId);
        if (Option.isNone(original)) return;
        // Revoking any session the socket has used closes it. Events only wake this loop
        // and the rows decide: revocations are written before they are published, and
        // clientRemoved also reports an expired session losing its last socket.
        const chain = [sessionId];
        const nextRemoval = Effect.gen(function* () {
          while (true) {
            const change = yield* PubSub.take(subscription);
            if (change.type === "clientRemoved" && chain.includes(change.sessionId)) return;
          }
        });
        let current = original.value;
        while (true) {
          const rows = yield* Effect.forEach(chain, readRow);
          if (rows.some((row) => Option.isNone(row) || row.value.revokedAt !== null)) return;
          // A use while the socket is open can extend the session, so its expiry is reread.
          const latest = rows.at(-1);
          if (latest !== undefined && Option.isSome(latest)) current = latest.value;
          const now = yield* DateTime.now;
          const remaining = current.expiresAt.epochMilliseconds - now.epochMilliseconds;
          if (remaining > 0) {
            yield* Effect.raceFirst(nextRemoval, Effect.sleep(Duration.millis(remaining)));
            continue;
          }
          const successorId =
            proofKeyThumbprint === undefined
              ? undefined
              : latestSessionByProofKey.get(proofKeyThumbprint);
          if (successorId === undefined || successorId === current.sessionId) return;
          const successor = yield* readRow(successorId);
          // The socket keeps its original scopes, so the renewal must still grant all of them.
          if (
            Option.isNone(successor) ||
            successor.value.subject !== original.value.subject ||
            !original.value.scopes.every((scope) => successor.value.scopes.includes(scope))
          ) {
            return;
          }
          chain.push(successorId);
          current = successor.value;
        }
      }),
    );
  });

  return SessionStore.of({
    cookieName,
    legacyCookieNames,
    issue,
    verify,
    issueWebSocketToken,
    verifyWebSocketToken,
    listActive,
    awaitInvalidation,
    get streamChanges() {
      return Stream.fromPubSub(changesPubSub);
    },
    revoke,
    revokeAllExcept,
    setFeedChannels,
    proofKeyThumbprintOf,
    revokeByProofKey,
    markConnected,
    markDisconnected,
  });
});

export const layer = Layer.effect(SessionStore, make).pipe(Layer.provideMerge(AuthSessions.layer));
