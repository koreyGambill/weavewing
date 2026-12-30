import {
  AuthAccessTokenType,
  AuthAccessWriteScope,
  AuthChannelsPostScope,
  FeedGrantName,
  AuthMcpClientAccess,
  AuthOrchestrationOperateScope,
  AuthStandardClientScopes,
  type AuthAccessTokenResult,
  type AuthBrowserSessionResult,
  type AuthClientMetadata,
  type AuthClientSession,
  type AuthCreatePairingCredentialInput,
  type AuthEnvironmentScope,
  type AuthPairingLink,
  type AuthPairingCredentialResult,
  type AuthServerProofTokenResult,
  AuthSessionId,
  type AuthSessionState,
  authScopeResponse,
  type ServerAuthDescriptor,
  type ServerAuthSessionMethod,
  type AuthWebSocketTicketResult,
  type AuthWebSocketTicketUse,
  DpopFailureReason,
  type DpopFailureReason as DpopFailureReasonType,
  mcpClientScopes,
  MCP_FEED_GRANT_LINK_SUBJECT_PREFIX,
  MCP_PEER_LINK_SUBJECT_PREFIX,
  type EnvironmentAuthInvalidReason,
  EnvironmentId,
  peerLinkSubject,
  peerLinkSubjectEnvironmentId,
} from "@weave/contracts";
import { isLocalLoopbackHost } from "@weave/shared/hostClassification";
import { encodeOAuthScope } from "@weave/shared/oauthScope";
import * as ByteSize from "effect/ByteSize";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as HttpServerRequest from "effect/http/HttpServerRequest";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ServerConfig from "../config.ts";
import * as EnvironmentAuthPolicy from "./EnvironmentAuthPolicy.ts";
import * as PairingGrantStore from "./PairingGrantStore.ts";
import * as ServerSecretStore from "./ServerSecretStore.ts";
import * as ServerProofs from "./ServerProofs.ts";
import * as SessionStore from "./SessionStore.ts";
import { REUSABLE_DEV_SESSION_EXPIRES_AT, resolveReusableDevAuth } from "./ReusableDevAuth.ts";
import { verifyRequestDpopProof } from "./dpop.ts";
import { rejectedCredentialOutcome } from "./connectionAttempts.ts";
import * as AuthAttemptBackoff from "./AuthAttemptBackoff.ts";
import * as ConnectionAttemptLog from "./ConnectionAttemptLog.ts";
import { DESKTOP_RENDERER_ORIGINS } from "../httpCors.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedLimits from "../policy/managedLimits.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import { MCP_APPROVAL_SUBJECT_PREFIX } from "../persistence/AuthPairingLinks.ts";
import { rawRequestTarget, requestUrl } from "../requestUrl.ts";
import { serverProofBody } from "@weave/shared/serverProof";

const DEFAULT_SESSION_SUBJECT = "cli-issued-session";
/** `Authorization` schemes of a one-use proof, and of the token `grantWebAccess` issues. */
const PROOF_AUTHORIZATION_SCHEME = "WeaveProof";
const WEB_ACCESS_AUTHORIZATION_SCHEME = "WeaveAccess";
/** Short, because whatever takes over the server's address receives it until the app notices. */
const WEB_ACCESS_TTL = Duration.minutes(3);
export const INTERNAL_ADMINISTRATIVE_BOOTSTRAP_SUBJECT = "administrative-bootstrap";

export interface IssuedPairingLink {
  readonly id: string;
  readonly credential: string;
  readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
  readonly subject: string;
  readonly label?: string;
  readonly createdAt: DateTime.Utc;
  readonly expiresAt: DateTime.Utc;
  /** The feeds a Post-to-feeds code allows. */
  readonly feedChannels?: ReadonlyArray<string>;
}

export interface IssuedBearerSession {
  readonly sessionId: AuthSessionId;
  readonly token: string;
  readonly method: "bearer-access-token";
  readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
  readonly subject: string;
  readonly client: AuthClientMetadata;
  readonly expiresAt: DateTime.Utc;
}

// MCP client tokens are restricted to /mcp; HTTP API and WebSocket RPC would bypass their access cap.
const MCP_CLIENT_SUBJECT = "mcp-client";
const MCP_CLIENT_IDENTITY_PREFIX = "mcp-client:";
const isMcpClientSubject = (subject: string) =>
  subject === MCP_CLIENT_SUBJECT ||
  subject.startsWith(MCP_CLIENT_IDENTITY_PREFIX) ||
  subject.startsWith(MCP_PEER_LINK_SUBJECT_PREFIX) ||
  subject.startsWith(MCP_FEED_GRANT_LINK_SUBJECT_PREFIX);
const MCP_CLIENT_SESSION_TTL = Duration.days(30);

export interface McpClientSession {
  readonly postingIdentity?: string;
  readonly sessionId: AuthSessionId;
  readonly label: string;
  readonly access: AuthMcpClientAccess;
  /** The feeds a Post-to-feeds session may post to, read on each request; empty allows none. */
  readonly feedChannels?: ReadonlyArray<string>;
  /** Another Weavewing environment's link, whose work here stays within it. */
  readonly peerLink: boolean;
  /** The environment the link was approved for, as its session records it. */
  readonly peerEnvironmentId?: EnvironmentId;
}

/** What a spent approval code grants one agent sign-in. */
export interface McpApprovalGrant {
  readonly access: AuthMcpClientAccess;
  /** A Post-to-feeds code's name and feeds, which its session takes in place of the client's. */
  readonly feedGrant?: {
    readonly label: string;
    readonly feedChannels: ReadonlyArray<string>;
    /** The code's id, which a Post-to-feeds link's session subject carries. */
    readonly codeId: string;
  };
}

export interface AuthenticatedSession {
  readonly sessionId: AuthSessionId;
  readonly subject: string;
  readonly method: ServerAuthSessionMethod;
  readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
  readonly proofKeyThumbprint?: string;
  readonly expiresAt?: DateTime.DateTime;
}

/** False for a token from `weavewing auth session issue`, which a program holds and not a person. */
export const isPersonalSession = ({ subject }: Pick<AuthenticatedSession, "subject">) =>
  subject !== DEFAULT_SESSION_SUBJECT;

const serverAuthInternalErrorContext = {
  cause: Schema.Defect(),
};

export class ServerAuthBootstrapCredentialValidationError extends Schema.TaggedError<ServerAuthBootstrapCredentialValidationError>()(
  "ServerAuthBootstrapCredentialValidationError",
  {
    ...serverAuthInternalErrorContext,
  },
) {
  override get message(): string {
    return "Failed to validate bootstrap credential.";
  }
}

export class ServerAuthSessionCredentialValidationError extends Schema.TaggedError<ServerAuthSessionCredentialValidationError>()(
  "ServerAuthSessionCredentialValidationError",
  {
    ...serverAuthInternalErrorContext,
  },
) {
  override get message(): string {
    return "Failed to validate session credential.";
  }
}

export class ServerAuthAuthenticatedSessionIssueError extends Schema.TaggedError<ServerAuthAuthenticatedSessionIssueError>()(
  "ServerAuthAuthenticatedSessionIssueError",
  {
    ...serverAuthInternalErrorContext,
  },
) {
  override get message(): string {
    return "Failed to issue authenticated session.";
  }
}

export class ServerAuthAuthenticatedAccessTokenIssueError extends Schema.TaggedError<ServerAuthAuthenticatedAccessTokenIssueError>()(
  "ServerAuthAuthenticatedAccessTokenIssueError",
  {
    ...serverAuthInternalErrorContext,
  },
) {
  override get message(): string {
    return "Failed to issue authenticated access token.";
  }
}

export class ServerAuthPairingLinkCreationError extends Schema.TaggedError<ServerAuthPairingLinkCreationError>()(
  "ServerAuthPairingLinkCreationError",
  {
    ...serverAuthInternalErrorContext,
  },
) {
  override get message(): string {
    return "Failed to create pairing link.";
  }
}

export class ServerAuthPairingLinksListError extends Schema.TaggedError<ServerAuthPairingLinksListError>()(
  "ServerAuthPairingLinksListError",
  {
    ...serverAuthInternalErrorContext,
  },
) {
  override get message(): string {
    return "Failed to list pairing links.";
  }
}

export class ServerAuthPairingLinkRevocationError extends Schema.TaggedError<ServerAuthPairingLinkRevocationError>()(
  "ServerAuthPairingLinkRevocationError",
  {
    ...serverAuthInternalErrorContext,
  },
) {
  override get message(): string {
    return "Failed to revoke pairing link.";
  }
}

export class ServerAuthSessionTokenIssueError extends Schema.TaggedError<ServerAuthSessionTokenIssueError>()(
  "ServerAuthSessionTokenIssueError",
  {
    ...serverAuthInternalErrorContext,
  },
) {
  override get message(): string {
    return "Failed to issue session token.";
  }
}

export class ServerAuthSessionsListError extends Schema.TaggedError<ServerAuthSessionsListError>()(
  "ServerAuthSessionsListError",
  {
    ...serverAuthInternalErrorContext,
  },
) {
  override get message(): string {
    return "Failed to list sessions.";
  }
}

export class ServerAuthSessionRevocationError extends Schema.TaggedError<ServerAuthSessionRevocationError>()(
  "ServerAuthSessionRevocationError",
  {
    ...serverAuthInternalErrorContext,
  },
) {
  override get message(): string {
    return "Failed to revoke session.";
  }
}

export class ServerAuthOtherSessionsRevocationError extends Schema.TaggedError<ServerAuthOtherSessionsRevocationError>()(
  "ServerAuthOtherSessionsRevocationError",
  {
    ...serverAuthInternalErrorContext,
  },
) {
  override get message(): string {
    return "Failed to revoke other sessions.";
  }
}

export class ServerAuthClientFeedChannelsError extends Schema.TaggedError<ServerAuthClientFeedChannelsError>()(
  "ServerAuthClientFeedChannelsError",
  {
    ...serverAuthInternalErrorContext,
  },
) {
  override get message(): string {
    return "Failed to change a sign-in's feeds.";
  }
}

export class ServerAuthWebSocketTokenIssueError extends Schema.TaggedError<ServerAuthWebSocketTokenIssueError>()(
  "ServerAuthWebSocketTokenIssueError",
  {
    ...serverAuthInternalErrorContext,
  },
) {
  override get message(): string {
    return "Failed to issue websocket token.";
  }
}

export class ServerAuthDpopReplayStateRecordError extends Schema.TaggedError<ServerAuthDpopReplayStateRecordError>()(
  "ServerAuthDpopReplayStateRecordError",
  {
    ...serverAuthInternalErrorContext,
  },
) {
  override get message(): string {
    return "Failed to record DPoP proof replay state.";
  }
}

export class ServerAuthDpopReplayKeyCalculationError extends Schema.TaggedError<ServerAuthDpopReplayKeyCalculationError>()(
  "ServerAuthDpopReplayKeyCalculationError",
  {
    ...serverAuthInternalErrorContext,
  },
) {
  override get message(): string {
    return "Failed to calculate DPoP replay key.";
  }
}

export const ServerAuthInternalError = Schema.Union([
  ServerAuthBootstrapCredentialValidationError,
  ServerAuthSessionCredentialValidationError,
  ServerAuthAuthenticatedSessionIssueError,
  ServerAuthAuthenticatedAccessTokenIssueError,
  ServerAuthPairingLinkCreationError,
  ServerAuthPairingLinksListError,
  ServerAuthPairingLinkRevocationError,
  ServerAuthSessionTokenIssueError,
  ServerAuthSessionsListError,
  ServerAuthSessionRevocationError,
  ServerAuthOtherSessionsRevocationError,
  ServerAuthClientFeedChannelsError,
  ServerAuthWebSocketTokenIssueError,
  ServerAuthDpopReplayStateRecordError,
  ServerAuthDpopReplayKeyCalculationError,
]);
export type ServerAuthInternalError = typeof ServerAuthInternalError.Type;
export const isServerAuthInternalError = Schema.is(ServerAuthInternalError);

export class ServerAuthMissingCredentialError extends Schema.TaggedError<ServerAuthMissingCredentialError>()(
  "ServerAuthMissingCredentialError",
  {},
) {
  override get message(): string {
    return "Server authentication credential is missing.";
  }
}

export class ServerAuthInvalidCredentialError extends Schema.TaggedError<ServerAuthInvalidCredentialError>()(
  "ServerAuthInvalidCredentialError",
  {
    diagnostic: Schema.optional(Schema.String),
    dpopFailureReason: Schema.optionalKey(DpopFailureReason),
    /** Set only when an authentic credential's unrevoked session has expired. */
    credentialExpired: Schema.optionalKey(Schema.Literal(true)),
    /** Set only when someone removed an authentic credential's working session. It still counts as a failure. */
    credentialRevoked: Schema.optionalKey(Schema.Literal(true)),
    /** Set when a client that sends proofs only has to send a new one. No guess, so never counted. */
    proofNeeded: Schema.optionalKey(Schema.Literals(["stale_proof", "proof_required"])),
    /** Set when a proof itself was refused, which says nothing about the sign-in it was made with. */
    proofRefused: Schema.optionalKey(Schema.Literal(true)),
    /** The session the credential named, once it verified, so a later refusal can be traced to it. */
    sessionId: Schema.optionalKey(AuthSessionId),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return "Server authentication credential is invalid.";
  }
}

export const ServerAuthCredentialError = Schema.Union([
  ServerAuthMissingCredentialError,
  ServerAuthInvalidCredentialError,
]);
export type ServerAuthCredentialError = typeof ServerAuthCredentialError.Type;
export const isServerAuthCredentialError = Schema.is(ServerAuthCredentialError);
const isServerAuthInvalidCredentialError = Schema.is(ServerAuthInvalidCredentialError);
export const serverAuthCredentialReason = (
  error: ServerAuthCredentialError,
): EnvironmentAuthInvalidReason =>
  error._tag === "ServerAuthMissingCredentialError"
    ? "missing_credential"
    : error.credentialExpired === true
      ? "expired_credential"
      : error.credentialRevoked === true
        ? "revoked_credential"
        : (error.proofNeeded ?? "invalid_credential");

export const serverAuthDpopFailureReason = (
  error: ServerAuthCredentialError,
): DpopFailureReasonType | undefined =>
  error._tag === "ServerAuthInvalidCredentialError" ? error.dpopFailureReason : undefined;

export class ServerAuthInvalidScopeError extends Schema.TaggedError<ServerAuthInvalidScopeError>()(
  "ServerAuthInvalidScopeError",
  {},
) {
  override get message(): string {
    return "The requested authentication scope is invalid.";
  }
}

export class ServerAuthScopeNotGrantedError extends Schema.TaggedError<ServerAuthScopeNotGrantedError>()(
  "ServerAuthScopeNotGrantedError",
  {},
) {
  override get message(): string {
    return "The requested authentication scope was not granted.";
  }
}

export const ServerAuthInvalidRequestError = Schema.Union([
  ServerAuthInvalidScopeError,
  ServerAuthScopeNotGrantedError,
]);
export type ServerAuthInvalidRequestError = typeof ServerAuthInvalidRequestError.Type;
export const isServerAuthInvalidRequestError = Schema.is(ServerAuthInvalidRequestError);
export const serverAuthInvalidRequestReason = (
  error: ServerAuthInvalidRequestError,
): "invalid_scope" | "scope_not_granted" =>
  error._tag === "ServerAuthInvalidScopeError" ? "invalid_scope" : "scope_not_granted";

export class ServerAuthMcpApprovalCodeError extends Schema.TaggedError<ServerAuthMcpApprovalCodeError>()(
  "ServerAuthMcpApprovalCodeError",
  { reason: Schema.Literals(["unknown_or_used", "not_a_pairing_code", "insufficient_scope"]) },
) {
  override get message(): string {
    return this.reason === "insufficient_scope"
      ? "That pairing code cannot grant this access. It has not been used, so choose an access level it grants, or create a code with the standard scopes."
      : this.reason === "not_a_pairing_code"
        ? "That is not a one-time pairing code."
        : "That pairing code is unknown, expired, or already used.";
  }
}

export class ServerAuthForbiddenOperationError extends Schema.TaggedError<ServerAuthForbiddenOperationError>()(
  "ServerAuthForbiddenOperationError",
  {},
) {
  override get message(): string {
    return "The current authentication session cannot revoke itself.";
  }
}

export class EnvironmentAuth extends Context.Service<
  EnvironmentAuth,
  {
    readonly getDescriptor: () => Effect.Effect<ServerAuthDescriptor>;
    /** Fails only once remote peers have passed the shared ceiling on rejected credentials. */
    readonly getSessionState: (
      request: HttpServerRequest.HttpServerRequest,
    ) => Effect.Effect<
      AuthSessionState,
      | ServerAuthInvalidCredentialError
      | ServerAuthInternalError
      | AuthAttemptBackoff.AuthAttemptBackoffError
    >;
    readonly createBrowserSession: (
      credential: string,
      requestMetadata: AuthClientMetadata,
      previousSessionToken?: string,
    ) => Effect.Effect<
      {
        readonly response: AuthBrowserSessionResult;
        readonly sessionToken: string;
        readonly cookieName?: string;
        readonly expireNormalCookie?: boolean;
      },
      ServerAuthInvalidCredentialError | ServerAuthInternalError
    >;
    readonly exchangeBootstrapCredentialForAccessToken: (
      credential: string,
      requestedScopes: ReadonlyArray<AuthEnvironmentScope> | undefined,
      requestMetadata: AuthClientMetadata,
      input?: {
        readonly proofKeyThumbprint?: string;
      },
    ) => Effect.Effect<
      AuthAccessTokenResult,
      ServerAuthInvalidCredentialError | ServerAuthInvalidRequestError | ServerAuthInternalError
    >;
    readonly createPairingLink: (input?: {
      readonly ttl?: Duration.Duration;
      readonly label?: string;
      readonly scopes?: ReadonlyArray<AuthEnvironmentScope>;
      readonly subject?: string;
      readonly proofKeyThumbprint?: string;
      readonly purpose?: "startup";
      readonly mcpApproval?: AuthMcpClientAccess;
      readonly feedChannels?: ReadonlyArray<string>;
    }) => Effect.Effect<
      IssuedPairingLink,
      ServerAuthInternalError | ManagedLimits.ManagedPolicyRefusedError
    >;
    readonly issuePairingCredential: (
      input?: AuthCreatePairingCredentialInput,
    ) => Effect.Effect<
      AuthPairingCredentialResult,
      ServerAuthInternalError | ManagedLimits.ManagedPolicyRefusedError
    >;
    readonly issueStartupPairingCredential: () => Effect.Effect<
      AuthPairingCredentialResult,
      ServerAuthInternalError
    >;
    readonly listPairingLinks: (input?: {
      readonly excludeSubjects?: ReadonlyArray<string>;
    }) => Effect.Effect<ReadonlyArray<AuthPairingLink>, ServerAuthInternalError>;
    readonly revokePairingLink: (id: string) => Effect.Effect<boolean, ServerAuthInternalError>;
    readonly issueSession: (input?: {
      readonly ttl?: Duration.Duration;
      readonly subject?: string;
      readonly scopes?: ReadonlyArray<AuthEnvironmentScope>;
      readonly label?: string;
    }) => Effect.Effect<IssuedBearerSession, ServerAuthInternalError>;
    readonly listSessions: () => Effect.Effect<
      ReadonlyArray<AuthClientSession>,
      ServerAuthInternalError
    >;
    readonly revokeSession: (
      sessionId: AuthSessionId,
    ) => Effect.Effect<boolean, ServerAuthInternalError>;
    /**
     * Completes when the session is revoked or expires. Also when that cannot be read, so that a
     * connection waiting for it ends rather than outlives its session.
     */
    readonly awaitSessionEnd: (
      session: Pick<AuthenticatedSession, "sessionId" | "proofKeyThumbprint">,
    ) => Effect.Effect<void>;
    readonly listClientSessions: (
      currentSessionId: AuthSessionId,
    ) => Effect.Effect<ReadonlyArray<AuthClientSession>, ServerAuthInternalError>;
    readonly revokeClientSession: (
      currentSessionId: AuthSessionId,
      targetSessionId: AuthSessionId,
    ) => Effect.Effect<boolean, ServerAuthForbiddenOperationError | ServerAuthInternalError>;
    readonly revokeOtherClientSessions: (
      currentSessionId: AuthSessionId,
    ) => Effect.Effect<number, ServerAuthInternalError>;
    /**
     * Ends the agent or link session `token` holds, and nothing else. Possessing the token is the
     * authority, so no other credential is needed; anything but a live MCP client token is ignored.
     * Fails when it could not check or end the session, so a caller never takes that as done.
     */
    readonly revokeMcpClientToken: (token: string) => Effect.Effect<void, ServerAuthInternalError>;
    /**
     * Replaces the feeds a Post-to-feeds sign-in or link may post to. Its next request sees them.
     * False when no active Post-to-feeds session has this id.
     */
    readonly setClientFeedChannels: (
      sessionId: AuthSessionId,
      feedChannels: ReadonlyArray<string>,
    ) => Effect.Effect<boolean, ServerAuthInternalError>;
    /**
     * Fails with `AuthAttemptBackoffError` only after the credential fails verification.
     * `webAccess` also takes the token from `grantWebAccess`; without it such a token opens nothing.
     */
    readonly authenticateHttpRequest: (
      request: HttpServerRequest.HttpServerRequest,
      options?: { readonly webAccess?: boolean },
    ) => Effect.Effect<
      AuthenticatedSession,
      | ServerAuthCredentialError
      | AuthAttemptBackoff.AuthAttemptBackoffError
      | ServerAuthInternalError
    >;
    /** Trades one use of a server proof for a short-lived token for ordinary web requests. */
    readonly grantWebAccess: (
      request: HttpServerRequest.HttpServerRequest,
      proof: string,
    ) => Effect.Effect<
      AuthServerProofTokenResult,
      | ServerAuthInvalidCredentialError
      | AuthAttemptBackoff.AuthAttemptBackoffError
      | ServerAuthInternalError
    >;
    readonly authenticateWebSocketUpgrade: (
      request: HttpServerRequest.HttpServerRequest,
      use: AuthWebSocketTicketUse,
    ) => Effect.Effect<
      AuthenticatedSession,
      | ServerAuthCredentialError
      | AuthAttemptBackoff.AuthAttemptBackoffError
      | ServerAuthInternalError
    >;
    readonly issueWebSocketTicket: (
      session: Pick<AuthenticatedSession, "sessionId" | "proofKeyThumbprint">,
      input?: { readonly use?: AuthWebSocketTicketUse },
    ) => Effect.Effect<AuthWebSocketTicketResult, ServerAuthInternalError>;
    readonly issueStartupPairingUrl: (
      baseUrl: string,
    ) => Effect.Effect<string, ServerAuthInternalError>;
    readonly authenticateMcpClient: (
      request: HttpServerRequest.HttpServerRequest,
    ) => Effect.Effect<
      McpClientSession,
      | ServerAuthCredentialError
      | AuthAttemptBackoff.AuthAttemptBackoffError
      | ServerAuthInternalError
    >;
    readonly issueMcpClientSession: (input: {
      readonly postingIdentity?: string;
      readonly label: string;
      readonly access: AuthMcpClientAccess;
      readonly peerLink: boolean;
      readonly peerEnvironmentId?: EnvironmentId;
      readonly feedChannels?: ReadonlyArray<string>;
      /** The Post-to-feeds code a link signed in with; required for such a link. */
      readonly feedGrantCodeId?: string;
      readonly client: AuthClientMetadata;
    }) => Effect.Effect<
      {
        readonly sessionId: AuthSessionId;
        readonly token: string;
        readonly expiresAt: DateTime.DateTime;
      },
      ServerAuthInternalError
    >;
    /**
     * Spends a code covering all granted scopes and returns the level it approves. A level-bound
     * code must name `access`. Rejects desktop grants and leaves refused codes unspent.
     */
    readonly consumeMcpApprovalCode: (
      code: string,
      access: AuthMcpClientAccess,
    ) => Effect.Effect<McpApprovalGrant, ServerAuthMcpApprovalCodeError | ServerAuthInternalError>;
  }
>()("weave/auth/EnvironmentAuth") {}

type BootstrapExchangeResult = {
  readonly response: AuthBrowserSessionResult;
  readonly sessionToken: string;
  readonly cookieName?: string;
  readonly expireNormalCookie?: boolean;
};

const AUTHORIZATION_PREFIX = "Bearer ";
const DPOP_AUTHORIZATION_PREFIX = "DPoP ";
const WebSocketUpgradeQuery = Schema.Struct({
  wsTicket: Schema.optionalKey(Schema.RedactedFromValue(Schema.String)),
  dpop: Schema.optionalKey(Schema.RedactedFromValue(Schema.String)),
  /** One use of a server proof, for a client that does not send its saved sign-in. */
  wsProof: Schema.optionalKey(Schema.RedactedFromValue(Schema.String)),
});
const decodeWebSocketUpgradeQuery = Schema.decodeEffect(WebSocketUpgradeQuery);

const bySessionPriority = (left: AuthClientSession, right: AuthClientSession) => {
  const leftCanManage = left.scopes.includes(AuthAccessWriteScope);
  const rightCanManage = right.scopes.includes(AuthAccessWriteScope);
  if (leftCanManage !== rightCanManage) {
    return leftCanManage ? -1 : 1;
  }
  if (left.connected !== right.connected) {
    return left.connected ? -1 : 1;
  }
  return right.issuedAt.epochMilliseconds - left.issuedAt.epochMilliseconds;
};

function toBootstrapExchangeError(
  cause: PairingGrantStore.BootstrapCredentialError,
): ServerAuthInvalidCredentialError | ServerAuthInternalError {
  if (PairingGrantStore.isBootstrapCredentialInternalError(cause)) {
    return new ServerAuthBootstrapCredentialValidationError({ cause });
  }

  return new ServerAuthInvalidCredentialError({
    cause,
  });
}

const rejectMcpClientAudience = <
  S extends { readonly subject: string; readonly sessionId: AuthSessionId },
>(
  session: S,
) =>
  isMcpClientSubject(session.subject)
    ? Effect.fail(
        new ServerAuthInvalidCredentialError({
          diagnostic: "MCP client sessions are only accepted by the MCP endpoint.",
          sessionId: session.sessionId,
        }),
      ).pipe(Effect.tap(() => Effect.logWarning("Rejected an MCP client session outside /mcp.")))
    : Effect.succeed(session);

// A refusal after the session verified, such as a bad DPoP proof, names that session.
const attributeToSession =
  (sessionId: AuthSessionId) =>
  <A, R>(effect: Effect.Effect<A, ServerAuthInvalidCredentialError | ServerAuthInternalError, R>) =>
    Effect.mapError(effect, (error) =>
      error._tag === "ServerAuthInvalidCredentialError" && error.sessionId === undefined
        ? new ServerAuthInvalidCredentialError({
            ...(error.diagnostic === undefined ? {} : { diagnostic: error.diagnostic }),
            ...(error.dpopFailureReason === undefined
              ? {}
              : { dpopFailureReason: error.dpopFailureReason }),
            ...(error.credentialExpired === undefined
              ? {}
              : { credentialExpired: error.credentialExpired }),
            ...(error.credentialRevoked === undefined
              ? {}
              : { credentialRevoked: error.credentialRevoked }),
            ...(error.cause === undefined ? {} : { cause: error.cause }),
            sessionId,
          })
        : error,
    );

const isEndedTicketError = Schema.is(SessionStore.WebSocketTokenExpiredError);
const mapSessionVerificationErrors = <A, R>(
  effect: Effect.Effect<A, SessionStore.SessionCredentialError, R>,
): Effect.Effect<A, ServerAuthInvalidCredentialError | ServerAuthInternalError, R> =>
  effect.pipe(
    Effect.mapError((cause) =>
      SessionStore.isSessionCredentialInvalidError(cause)
        ? new ServerAuthInvalidCredentialError({
            cause,
            // The store raises these only for an authentic credential (valid signature, or the
            // reusable dev secret) whose session exists, and expiry only when unrevoked. An expired WebSocket ticket is
            // not an expired session, so it stays invalid.
            ...(cause._tag === "SessionTokenExpiredError" ||
            cause._tag === "WebSocketSessionExpiredError"
              ? { credentialExpired: true as const }
              : {}),
            ...((cause._tag === "SessionTokenRevokedError" ||
              cause._tag === "WebSocketSessionRevokedError") &&
            cause.accessRemoved === true
              ? { credentialRevoked: true as const }
              : {}),
          })
        : new ServerAuthSessionCredentialValidationError({ cause }),
    ),
  );

const provenBodies = new WeakMap<object, Uint8Array>();

/**
 * The body of a request that signed in with a proof, which reads it. Its stream is used up then, so
 * a route that would pass the stream on uses these bytes instead. Undefined for any other sign-in.
 */
export const provenRequestBody = (
  request: HttpServerRequest.HttpServerRequest,
): Uint8Array | undefined => provenBodies.get(request.source);

export function parseBearerToken(request: HttpServerRequest.HttpServerRequest): string | null {
  const header = request.headers["authorization"];
  if (typeof header !== "string" || !/^Bearer /i.test(header)) {
    return null;
  }
  const token = header.slice(AUTHORIZATION_PREFIX.length).trim();
  return token.length > 0 ? token : null;
}

function parseDpopToken(request: HttpServerRequest.HttpServerRequest): string | null {
  const header = request.headers["authorization"];
  if (typeof header !== "string" || !/^DPoP /i.test(header)) {
    return null;
  }
  const token = header.slice(DPOP_AUTHORIZATION_PREFIX.length).trim();
  return token.length > 0 ? token : null;
}

export function selectRequestCredential(
  request: HttpServerRequest.HttpServerRequest,
  cookieName: string,
  legacyCookieNames: ReadonlyArray<string>,
) {
  const cookieToken = request.cookies[cookieName];
  if (cookieToken) {
    return { token: cookieToken, source: "cookie" } as const;
  }

  const bearerToken = parseBearerToken(request);
  if (bearerToken !== null) {
    return { token: bearerToken, source: "bearer" } as const;
  }

  const dpopToken = parseDpopToken(request);
  if (dpopToken !== null) {
    return { token: dpopToken, source: "dpop" } as const;
  }

  const legacyToken = legacyCookieNames
    .map((name) => request.cookies[name])
    .find((token) => token !== undefined);
  if (legacyToken !== undefined) {
    return { token: legacyToken, source: "legacy-cookie" } as const;
  }

  return undefined;
}

type RequestCredentialSource = NonNullable<ReturnType<typeof selectRequestCredential>>["source"];

export const isBrowserCookieCredential = (source: RequestCredentialSource | "dev-cookie") =>
  source === "cookie" || source === "legacy-cookie" || source === "dev-cookie";

function firstHeaderValue(value: string | undefined): string | undefined {
  const first = value?.split(",")[0]?.trim().toLowerCase();
  return first && first.length > 0 ? first : undefined;
}

// Missing Origin allows same-origin reads and non-browser clients; otherwise require
// same-origin Sec-Fetch-Site, this server's host (including X-Forwarded-Host), or a trusted app origin.
function isBrowserOriginAllowed(
  request: HttpServerRequest.HttpServerRequest,
  trustedOrigins: ReadonlySet<string>,
): boolean {
  const origin = request.headers.origin;
  if (origin === undefined) return true;
  if (request.headers["sec-fetch-site"] === "same-origin") return true;
  if (trustedOrigins.has(origin)) return true;
  let originHost: string;
  try {
    originHost = new URL(origin).host.toLowerCase();
  } catch {
    return false;
  }
  if (originHost === "") return false;
  return (
    originHost === firstHeaderValue(request.headers.host) ||
    originHost === firstHeaderValue(request.headers["x-forwarded-host"])
  );
}

/** @public */
export const make = Effect.gen(function* () {
  const policy = yield* EnvironmentAuthPolicy.EnvironmentAuthPolicy;
  const bootstrapCredentials = yield* PairingGrantStore.PairingGrantStore;
  const sessions = yield* SessionStore.SessionStore;
  const serverProofs = yield* ServerProofs.ServerProofs;
  const secretStore = yield* ServerSecretStore.ServerSecretStore;
  const digest = yield* Digest.Digest;
  const descriptor = yield* policy.getDescriptor();
  const config = yield* ServerConfig.ServerConfig;
  const managedPolicy = yield* ManagedPolicy.ManagedPolicy;
  const attemptLog = yield* ConnectionAttemptLog.ConnectionAttemptLog;
  const backoff = yield* AuthAttemptBackoff.AuthAttemptBackoff;
  const devAuth = resolveReusableDevAuth(config);
  // The backoff records its own refusals. Clients learn from `proof_required` which requests to
  // prove, so in ordinary use it would crowd real refusals out of the log.
  const recordRejection =
    (request: HttpServerRequest.HttpServerRequest) =>
    (
      error:
        | ServerAuthCredentialError
        | AuthAttemptBackoff.AuthAttemptBackoffError
        | ServerAuthInternalError,
    ) =>
      error._tag === "AuthAttemptBackoffError" ||
      (error._tag === "ServerAuthInvalidCredentialError" && error.proofNeeded === "proof_required")
        ? Effect.void
        : attemptLog.record(request, rejectedCredentialOutcome(error));
  // Runs only once a credential has failed verification, so a valid session is never delayed.
  // A request with no credential is neither counted nor refused, and neither is an authentic
  // session that expired: it is no guess, and a 429 would hide that the device must pair again.
  const backOffRejectedCredential =
    (request: HttpServerRequest.HttpServerRequest) =>
    <A, E, R>(effect: Effect.Effect<A, E | ServerAuthInvalidCredentialError, R>) =>
      Effect.catchIf(
        effect,
        (error): error is ServerAuthInvalidCredentialError =>
          isServerAuthInvalidCredentialError(error) &&
          error.credentialExpired !== true &&
          error.proofNeeded === undefined,
        (error) =>
          backoff
            .check(request)
            .pipe(
              Effect.andThen(backoff.recordFailure(request)),
              Effect.andThen(Effect.fail(error)),
            ),
      );

  const authenticateToken = (
    token: string,
  ): Effect.Effect<
    AuthenticatedSession,
    ServerAuthInvalidCredentialError | ServerAuthInternalError
  > =>
    sessions.verify(token).pipe(
      Effect.tapError((cause) =>
        SessionStore.isSessionCredentialInvalidError(cause)
          ? Effect.logWarning("Rejected authenticated session credential.").pipe(
              Effect.annotateLogs({
                reason: cause.message,
              }),
            )
          : Effect.void,
      ),
      mapSessionVerificationErrors,
      Effect.flatMap(rejectMcpClientAudience),
      Effect.map((session) => ({
        sessionId: session.sessionId,
        subject: session.subject,
        method: session.method,
        scopes: session.scopes,
        ...(session.proofKeyThumbprint ? { proofKeyThumbprint: session.proofKeyThumbprint } : {}),
        ...(session.expiresAt ? { expiresAt: session.expiresAt } : {}),
      })),
    );

  const authenticateProof = Effect.fn("EnvironmentAuth.authenticateProof")(function* (
    text: string,
    use: ServerProofs.RedeemedUse,
  ) {
    const redeemed = yield* serverProofs.redeem(text, use).pipe(
      Effect.mapError(
        (cause) =>
          new ServerAuthInvalidCredentialError({
            diagnostic: cause.message,
            proofRefused: true,
            ...(cause.stale ? { proofNeeded: "stale_proof" as const } : {}),
          }),
      ),
    );
    const { body, certify } = redeemed;
    return { session: yield* authenticateToken(redeemed.signIn), body, certify };
  });

  /** Signs in by a proof of this one request, whose body is read only after the proof is checked. */
  const authenticateProvenRequest = Effect.fn("EnvironmentAuth.authenticateProvenRequest")(
    function* (request: HttpServerRequest.HttpServerRequest, proof: string) {
      const { session, body } = yield* authenticateProof(proof, {
        purpose: "request",
        method: request.method,
        target: rawRequestTarget(request),
      });
      const announced = body!;
      const bytes = new Uint8Array(
        yield* request.arrayBuffer.pipe(
          Effect.provideService(HttpServerRequest.MaxBodySize, ByteSize.bytes(announced.size)),
          // As for any other body that cannot be read: 413 when it is too large, and no failed
          // sign-in.
          Effect.orDie,
        ),
      );
      if (bytes.length !== announced.size || serverProofBody(bytes).hash !== announced.hash) {
        // The proof was genuine, so its holder is not held off for a body that changed on the way.
        return yield* new ServerAuthInvalidCredentialError({
          diagnostic: "The body is not the one that was proven.",
          proofNeeded: "stale_proof",
          sessionId: session.sessionId,
        });
      }
      provenBodies.set(request.source, bytes);
      return session;
    },
  );

  const authenticateWebAccess = Effect.fn("EnvironmentAuth.authenticateWebAccess")(function* (
    token: string,
  ) {
    const session = yield* sessions.verifyWebSocketToken(token).pipe(
      mapSessionVerificationErrors,
      Effect.mapError((error) =>
        // Every client meets this in ordinary use, so it is no failed sign-in.
        isServerAuthInvalidCredentialError(error) && isEndedTicketError(error.cause)
          ? new ServerAuthInvalidCredentialError({
              diagnostic: "The token for web requests has ended.",
              proofNeeded: "proof_required",
              sessionId: error.cause.sessionId,
            })
          : error,
      ),
      Effect.flatMap(rejectMcpClientAudience),
    );
    if (session.audience !== "web") {
      return yield* new ServerAuthInvalidCredentialError({
        diagnostic: "Not a token for web requests.",
        sessionId: session.sessionId,
      });
    }
    return {
      sessionId: session.sessionId,
      subject: session.subject,
      method: session.method,
      scopes: session.scopes,
      ...(session.expiresAt ? { expiresAt: session.expiresAt } : {}),
    };
  });

  const resolveRequestCredential = (request: HttpServerRequest.HttpServerRequest) => {
    const selectedCredential = selectRequestCredential(
      request,
      sessions.cookieName,
      sessions.legacyCookieNames,
    );
    const hasAuthorization = request.headers.authorization !== undefined;
    const devCookieToken = devAuth ? request.cookies[devAuth.cookieName] : undefined;
    return (
      selectedCredential ??
      (!hasAuthorization && devCookieToken !== undefined
        ? { token: devCookieToken, source: "dev-cookie" as const }
        : undefined)
    );
  };

  // Cookies span ports; reject cookie-authenticated requests and sockets from other same-site origins.
  const trustedBrowserOrigins = new Set<string>([
    ...(config.devUrl ? [config.devUrl.origin] : []),
    ...DESKTOP_RENDERER_ORIGINS,
    ...config.devAllowedOrigins,
  ]);

  const authenticateRequest = (
    request: HttpServerRequest.HttpServerRequest,
    options?: { readonly webAccess?: boolean },
  ): Effect.Effect<AuthenticatedSession, ServerAuthCredentialError | ServerAuthInternalError> => {
    // Before cookies: a client that sends one of these never means the browser's own sign-in.
    const [scheme, sent] = request.headers.authorization?.split(" ", 2) ?? [];
    if (scheme === PROOF_AUTHORIZATION_SCHEME) {
      return authenticateProvenRequest(request, sent ?? "");
    }
    if (scheme === WEB_ACCESS_AUTHORIZATION_SCHEME) {
      return options?.webAccess === true
        ? authenticateWebAccess(sent ?? "")
        : Effect.fail(
            new ServerAuthInvalidCredentialError({
              diagnostic: "This request needs a proof of its own.",
              proofNeeded: "proof_required",
            }),
          );
    }
    const dpopToken = parseDpopToken(request);
    const credential = resolveRequestCredential(request);
    if (!credential?.token) {
      return Effect.fail(new ServerAuthMissingCredentialError({}));
    }
    if (
      isBrowserCookieCredential(credential.source) &&
      !isBrowserOriginAllowed(request, trustedBrowserOrigins)
    ) {
      return Effect.fail(
        new ServerAuthInvalidCredentialError({
          diagnostic: "Browser sessions are only accepted from the app's own origin.",
        }),
      );
    }
    return authenticateToken(credential.token).pipe(
      Effect.flatMap((session) =>
        Effect.suspend(() => {
          if (session.proofKeyThumbprint) {
            if (!dpopToken || dpopToken !== credential.token) {
              return Effect.fail(
                new ServerAuthInvalidCredentialError({
                  diagnostic: "DPoP-bound access token requires DPoP authorization.",
                  dpopFailureReason: "invalid_proof",
                }),
              );
            }
            return verifyRequestDpopProof({
              request,
              expectedThumbprint: session.proofKeyThumbprint,
              expectedAccessToken: dpopToken,
            }).pipe(
              Effect.provideService(ServerSecretStore.ServerSecretStore, secretStore),
              Effect.provideService(Digest.Digest, digest),
              Effect.as(session),
            );
          }
          if (dpopToken) {
            return Effect.fail(
              new ServerAuthInvalidCredentialError({
                diagnostic: "DPoP authorization requires a proof-bound access token.",
                dpopFailureReason: "invalid_proof",
              }),
            );
          }
          return Effect.succeed(session);
        }).pipe(attributeToSession(session.sessionId)),
      ),
    );
  };

  const getSessionState: EnvironmentAuth["Service"]["getSessionState"] = (request) =>
    authenticateRequest(request).pipe(
      Effect.map(
        (session) =>
          ({
            authenticated: true,
            auth: descriptor,
            ...authScopeResponse(session.scopes),
            sessionMethod: session.method,
            ...(session.expiresAt ? { expiresAt: DateTime.toUtc(session.expiresAt) } : {}),
          }) satisfies AuthSessionState,
      ),
      Effect.catchIf(isServerAuthCredentialError, (error) => {
        // A visitor with no credential is the normal signed-out probe, not a failed attempt. A
        // rejected one counts only toward the shared ceiling: a stale cookie probes on every page
        // load, and must not hold off the address its owner is about to pair from.
        const recorded =
          error._tag === "ServerAuthMissingCredentialError"
            ? Effect.void
            : recordRejection(request)(error).pipe(
                Effect.andThen(
                  isServerAuthInvalidCredentialError(error) &&
                    error.credentialExpired !== true &&
                    error.proofNeeded === undefined
                    ? backoff.recordRemoteFailure(request)
                    : Effect.void,
                ),
              );
        // "Signed out" would be wrong here: the client only has to prove the request again.
        return error._tag === "ServerAuthInvalidCredentialError" &&
          (error.proofRefused === true || error.proofNeeded !== undefined)
          ? Effect.andThen(recorded, Effect.fail(error))
          : Effect.as(recorded, {
              authenticated: false,
              auth: descriptor,
            } satisfies AuthSessionState);
      }),
      Effect.withSpan("EnvironmentAuth.getSessionState"),
    );

  const createBrowserSession: EnvironmentAuth["Service"]["createBrowserSession"] = Effect.fn(
    "EnvironmentAuth.createBrowserSession",
  )(function* (credential, requestMetadata, previousSessionToken) {
    if (devAuth?.matches(credential)) {
      return yield* sessions.verify(credential).pipe(
        mapSessionVerificationErrors,
        Effect.flatMap((session) =>
          DateTime.now.pipe(
            Effect.map(
              (now) =>
                ({
                  response: {
                    authenticated: true,
                    ...authScopeResponse(session.scopes),
                    sessionMethod: session.method,
                    expiresAt: DateTime.toUtc(DateTime.add(now, { days: 30 })),
                  } satisfies AuthBrowserSessionResult,
                  sessionToken: credential,
                  cookieName: devAuth.cookieName,
                  expireNormalCookie: true,
                }) satisfies BootstrapExchangeResult,
            ),
          ),
        ),
        Effect.withSpan("EnvironmentAuth.createBrowserSession"),
      );
    }
    const previousSession =
      previousSessionToken === undefined
        ? undefined
        : yield* sessions.verify(previousSessionToken).pipe(
            Effect.catchIf(SessionStore.isSessionCredentialInvalidError, () => Effect.void),
            Effect.mapError((cause) => new ServerAuthSessionCredentialValidationError({ cause })),
          );
    const grant = yield* bootstrapCredentials
      .consume(credential)
      .pipe(Effect.mapError(toBootstrapExchangeError));
    const session = yield* sessions
      .issue({
        method: "browser-session-cookie",
        subject: grant.subject,
        scopes: grant.scopes,
        ...(previousSession?.method === "browser-session-cookie"
          ? { replaceSessionId: previousSession.sessionId }
          : {}),
        client: {
          ...requestMetadata,
          ...(grant.label ? { label: grant.label } : {}),
        },
      })
      .pipe(Effect.mapError((cause) => new ServerAuthAuthenticatedSessionIssueError({ cause })));
    return {
      response: {
        authenticated: true,
        ...authScopeResponse(session.scopes),
        sessionMethod: session.method,
        expiresAt: DateTime.toUtc(session.expiresAt),
      } satisfies AuthBrowserSessionResult,
      sessionToken: session.token,
    } satisfies BootstrapExchangeResult;
  });

  type ResolvedBootstrapGrant = Pick<
    PairingGrantStore.BootstrapGrant,
    "scopes" | "subject" | "label" | "feedChannels" | "pairingLinkId"
  > & {
    readonly method: PairingGrantStore.BootstrapGrant["method"] | "reusable-dev-token";
  };
  const resolveBootstrapGrant = (
    credential: string,
    input?: {
      readonly proofKeyThumbprint?: string;
      readonly requestedScopes?: ReadonlyArray<AuthEnvironmentScope>;
      readonly requiredScopes?: ReadonlyArray<AuthEnvironmentScope>;
      /** Only an agent sign-in opts in to spending a code issued for it. */
      readonly mcpApproval?: AuthMcpClientAccess;
    },
  ): Effect.Effect<
    ResolvedBootstrapGrant,
    ServerAuthInvalidCredentialError | ServerAuthInternalError | ServerAuthScopeNotGrantedError
  > => {
    if (!devAuth?.matches(credential)) {
      return bootstrapCredentials
        .consume(credential, input)
        .pipe(
          Effect.mapError((cause) =>
            cause._tag === "BootstrapCredentialScopeNotGrantedError"
              ? new ServerAuthScopeNotGrantedError({})
              : toBootstrapExchangeError(cause),
          ),
        );
    }
    return sessions.verify(credential).pipe(
      mapSessionVerificationErrors,
      Effect.filterOrFail(
        (session) =>
          input?.requiredScopes === undefined ||
          input.requiredScopes.every((scope) => session.scopes.includes(scope)),
        () => new ServerAuthScopeNotGrantedError({}),
      ),
      Effect.map(
        (session) =>
          ({
            method: "reusable-dev-token",
            scopes: session.scopes,
            subject: "reusable-dev-token-child",
          }) satisfies ResolvedBootstrapGrant,
      ),
    );
  };

  const exchangeBootstrapCredentialForAccessToken: EnvironmentAuth["Service"]["exchangeBootstrapCredentialForAccessToken"] =
    (credential, requestedScopes, requestMetadata, input) => {
      return resolveBootstrapGrant(credential, {
        ...input,
        ...(requestedScopes !== undefined ? { requestedScopes } : {}),
      }).pipe(
        Effect.flatMap((grant) =>
          Effect.gen(function* () {
            const grantedScopes =
              requestedScopes === undefined
                ? grant.scopes
                : [...new Set(requestedScopes)].filter((scope) => grant.scopes.includes(scope));
            if (grantedScopes.length === 0) {
              return yield* new ServerAuthScopeNotGrantedError({});
            }
            return yield* sessions
              .issue({
                method: input?.proofKeyThumbprint ? "dpop-access-token" : "bearer-access-token",
                subject: grant.subject,
                scopes: grantedScopes,
                // A device paired with a pairing code keeps its bearer session while it
                // is used; a DPoP session is short-lived and renewed by its key instead.
                // The startup code shares the method under its own subject and stays fixed.
                ...(input?.proofKeyThumbprint
                  ? {
                      proofKeyThumbprint: input.proofKeyThumbprint,
                      ttl: Duration.hours(1),
                    }
                  : {
                      extendsOnUse:
                        grant.method === "one-time-token" && grant.subject === "one-time-token",
                    }),
                replaceActiveForSubjectAndMethod: grant.method === "desktop-bootstrap",
                client: {
                  ...requestMetadata,
                  ...(grant.label ? { label: grant.label } : {}),
                },
              })
              .pipe(
                Effect.mapError(
                  (cause) => new ServerAuthAuthenticatedAccessTokenIssueError({ cause }),
                ),
              );
          }),
        ),
        Effect.flatMap((session) =>
          DateTime.now.pipe(
            Effect.map(
              (now) =>
                ({
                  access_token: session.token,
                  issued_token_type: AuthAccessTokenType,
                  token_type: input?.proofKeyThumbprint ? "DPoP" : "Bearer",
                  expires_in: Math.max(
                    0,
                    Math.floor(
                      (session.expiresAt.epochMilliseconds - now.epochMilliseconds) / 1000,
                    ),
                  ),
                  scope: encodeOAuthScope(session.scopes),
                }) satisfies AuthAccessTokenResult,
            ),
          ),
        ),
        Effect.withSpan("EnvironmentAuth.exchangeBootstrapCredentialForAccessToken"),
      );
    };

  const toPairingCredential = (issued: IssuedPairingLink): AuthPairingCredentialResult => ({
    id: issued.id,
    credential: issued.credential,
    ...(issued.label ? { label: issued.label } : {}),
    expiresAt: issued.expiresAt,
  });

  const issuePairingLink = Effect.fn("EnvironmentAuth.issuePairingLink")(
    function* (input: Parameters<EnvironmentAuth["Service"]["createPairingLink"]>[0]) {
      const createdAt = yield* DateTime.now;
      // Every code that can post to feeds is bound to that level, so no other sign-in can spend it.
      const mcpApproval = input?.scopes?.includes(AuthChannelsPostScope)
        ? "post-to-feeds"
        : input?.mcpApproval;
      const issued = yield* bootstrapCredentials.issueOneTimeToken({
        scopes: input?.scopes ?? AuthStandardClientScopes,
        subject: input?.subject ?? "one-time-token",
        ...(input?.ttl ? { ttl: input.ttl } : {}),
        ...(input?.label ? { label: input.label } : {}),
        ...(input?.proofKeyThumbprint ? { proofKeyThumbprint: input.proofKeyThumbprint } : {}),
        ...(input?.purpose ? { purpose: input.purpose } : {}),
        ...(mcpApproval ? { mcpApproval } : {}),
        ...(input?.feedChannels ? { feedChannels: input.feedChannels } : {}),
      });
      return {
        id: issued.id,
        credential: issued.credential,
        scopes: input?.scopes ?? AuthStandardClientScopes,
        subject: input?.subject ?? "one-time-token",
        ...(issued.label ? { label: issued.label } : {}),
        createdAt: DateTime.toUtc(createdAt),
        expiresAt: DateTime.toUtc(issued.expiresAt),
        ...(input?.feedChannels ? { feedChannels: input.feedChannels } : {}),
      } satisfies IssuedPairingLink;
    },
    Effect.mapError((cause) => new ServerAuthPairingLinkCreationError({ cause })),
  );

  const createPairingLink: EnvironmentAuth["Service"]["createPairingLink"] = Effect.fn(
    "EnvironmentAuth.createPairingLink",
  )(function* (input) {
    // The startup link is for a browser on this machine; every other link lets a device pair.
    if (input?.purpose !== "startup" && !ManagedLimits.allowsRemoteClients(managedPolicy)) {
      return yield* ManagedLimits.refuseRemoteClients(
        managedPolicy,
        "so this server cannot create pairing links",
      );
    }
    return yield* issuePairingLink(input);
  });

  const listPairingLinks: EnvironmentAuth["Service"]["listPairingLinks"] = (input) =>
    bootstrapCredentials.listActive().pipe(
      Effect.map((pairingLinks) => {
        const excludedSubjects = input?.excludeSubjects ?? [
          INTERNAL_ADMINISTRATIVE_BOOTSTRAP_SUBJECT,
        ];
        return pairingLinks
          .filter(
            (pairingLink) =>
              !excludedSubjects.includes(pairingLink.subject) &&
              !pairingLink.subject.startsWith(MCP_APPROVAL_SUBJECT_PREFIX),
          )
          .map((link) => ({ ...link, ...authScopeResponse(link.scopes) }))
          .toSorted(
            (left, right) => right.createdAt.epochMilliseconds - left.createdAt.epochMilliseconds,
          );
      }),
      Effect.mapError((cause) => new ServerAuthPairingLinksListError({ cause })),
      Effect.withSpan("EnvironmentAuth.listPairingLinks"),
    );

  const revokePairingLink: EnvironmentAuth["Service"]["revokePairingLink"] = (id) =>
    bootstrapCredentials.revoke(id).pipe(
      Effect.mapError((cause) => new ServerAuthPairingLinkRevocationError({ cause })),
      Effect.withSpan("EnvironmentAuth.revokePairingLink"),
    );

  const issueSession: EnvironmentAuth["Service"]["issueSession"] = (input) =>
    sessions
      .issue({
        subject: input?.subject ?? DEFAULT_SESSION_SUBJECT,
        method: "bearer-access-token",
        scopes: input?.scopes ?? AuthStandardClientScopes,
        client: {
          ...(input?.label ? { label: input.label } : {}),
          deviceType: "bot",
        },
        ...(input?.ttl ? { ttl: input.ttl } : {}),
      })
      .pipe(
        Effect.map(
          (issued) =>
            ({
              sessionId: issued.sessionId,
              token: issued.token,
              method: "bearer-access-token",
              scopes: issued.scopes,
              subject: input?.subject ?? DEFAULT_SESSION_SUBJECT,
              client: issued.client,
              expiresAt: DateTime.toUtc(issued.expiresAt),
            }) satisfies IssuedBearerSession,
        ),
        Effect.mapError((cause) => new ServerAuthSessionTokenIssueError({ cause })),
        Effect.withSpan("EnvironmentAuth.issueSession"),
      );

  const listSessions: EnvironmentAuth["Service"]["listSessions"] = () =>
    sessions.listActive().pipe(
      Effect.map((activeSessions) => activeSessions.toSorted(bySessionPriority)),
      Effect.mapError((cause) => new ServerAuthSessionsListError({ cause })),
      Effect.withSpan("EnvironmentAuth.listSessions"),
    );

  const revokeSession: EnvironmentAuth["Service"]["revokeSession"] = (sessionId) =>
    sessions.revoke(sessionId).pipe(
      Effect.mapError((cause) => new ServerAuthSessionRevocationError({ cause })),
      Effect.withSpan("EnvironmentAuth.revokeSession"),
    );

  const awaitSessionEnd: EnvironmentAuth["Service"]["awaitSessionEnd"] = (session) =>
    sessions
      .awaitInvalidation(session.sessionId, session.proofKeyThumbprint)
      .pipe(
        Effect.catch((cause) =>
          Effect.logWarning("Could not follow a session, so its connection ends.", { cause }),
        ),
      );

  const revokeOtherSessionsExcept = (sessionId: AuthSessionId) =>
    sessions.revokeAllExcept(sessionId).pipe(
      Effect.mapError((cause) => new ServerAuthOtherSessionsRevocationError({ cause })),
      Effect.withSpan("EnvironmentAuth.revokeOtherSessionsExcept"),
    );

  const issuePairingCredential: EnvironmentAuth["Service"]["issuePairingCredential"] = (input) => {
    const access =
      input?.feedChannels !== undefined || input?.scopes?.includes(AuthChannelsPostScope)
        ? "post-to-feeds"
        : input?.access;
    return createPairingLink({
      scopes: access ? mcpClientScopes(access) : (input?.scopes ?? AuthStandardClientScopes),
      subject: "one-time-token",
      ...(input?.label ? { label: input.label } : {}),
      ...(access ? { mcpApproval: access } : {}),
      ...(input?.feedChannels ? { feedChannels: input.feedChannels } : {}),
    }).pipe(
      Effect.map((issued) => ({
        ...toPairingCredential(issued),
        ...(access ? { access } : {}),
        ...(input?.feedChannels ? { feedChannels: input.feedChannels } : {}),
      })),
      Effect.withSpan("EnvironmentAuth.issuePairingCredential"),
    );
  };

  const issueStartupPairingCredential: EnvironmentAuth["Service"]["issueStartupPairingCredential"] =
    () => {
      // Unguarded: startup already refused auth policies the managed policy leaves out.
      const fallback = issuePairingLink({
        scopes: AuthStandardClientScopes,
        subject: INTERNAL_ADMINISTRATIVE_BOOTSTRAP_SUBJECT,
        purpose: "startup",
      }).pipe(Effect.map(toPairingCredential));
      if (!devAuth) {
        return fallback.pipe(Effect.withSpan("EnvironmentAuth.issueStartupPairingCredential"));
      }
      return sessions.verify(devAuth.credential).pipe(
        Effect.map(
          (session) =>
            ({
              id: session.sessionId,
              credential: devAuth.credential,
              label: "Reusable dev token",
              expiresAt: DateTime.toUtc(session.expiresAt ?? REUSABLE_DEV_SESSION_EXPIRES_AT),
            }) satisfies AuthPairingCredentialResult,
        ),
        Effect.catch((cause) =>
          SessionStore.isSessionCredentialInvalidError(cause)
            ? fallback
            : Effect.fail(new ServerAuthPairingLinkCreationError({ cause })),
        ),
        Effect.withSpan("EnvironmentAuth.issueStartupPairingCredential"),
      );
    };

  const listClientSessions: EnvironmentAuth["Service"]["listClientSessions"] = (currentSessionId) =>
    listSessions().pipe(
      Effect.map((clientSessions) =>
        clientSessions.map((clientSession): AuthClientSession => ({
          ...clientSession,
          ...authScopeResponse(clientSession.scopes),
          current: clientSession.sessionId === currentSessionId,
        })),
      ),
      Effect.withSpan("EnvironmentAuth.listClientSessions"),
    );

  const revokeClientSession: EnvironmentAuth["Service"]["revokeClientSession"] = Effect.fn(
    "EnvironmentAuth.revokeClientSession",
  )(function* (currentSessionId, targetSessionId) {
    if (currentSessionId === targetSessionId) {
      return yield* new ServerAuthForbiddenOperationError({});
    }
    return yield* revokeSession(targetSessionId);
  });

  const revokeOtherClientSessions: EnvironmentAuth["Service"]["revokeOtherClientSessions"] =
    Effect.fn("EnvironmentAuth.revokeOtherClientSessions")(function* (currentSessionId) {
      return yield* revokeOtherSessionsExcept(currentSessionId);
    });

  const issueStartupPairingUrl: EnvironmentAuth["Service"]["issueStartupPairingUrl"] = (baseUrl) =>
    issueStartupPairingCredential().pipe(
      Effect.map((issued) => {
        const url = new URL(baseUrl);
        url.pathname = "/pair";
        url.searchParams.delete("token");
        url.hash = new URLSearchParams([["token", issued.credential]]).toString();
        return url.toString();
      }),
      Effect.withSpan("EnvironmentAuth.issueStartupPairingUrl"),
    );

  // Only the RPC socket's ticket is bound to the client's proof key. The media
  // routes reuse one ticket across <img>, EventSource and several sockets, and
  // each of those would need its own single-use proof.
  const issueWebSocketTicket: EnvironmentAuth["Service"]["issueWebSocketTicket"] = (
    session,
    input,
  ) =>
    sessions
      .issueWebSocketToken(session.sessionId, {
        ...(input?.use ? { audience: input.use } : {}),
        ...(input?.use === "rpc" && session.proofKeyThumbprint
          ? { proofKeyThumbprint: session.proofKeyThumbprint }
          : {}),
      })
      .pipe(
        Effect.mapError((cause) => new ServerAuthWebSocketTokenIssueError({ cause })),
        Effect.map(
          (issued) =>
            ({
              ticket: Redacted.make(issued.token),
              expiresAt: DateTime.toUtc(issued.expiresAt),
            }) satisfies AuthWebSocketTicketResult,
        ),
        Effect.withSpan("EnvironmentAuth.issueWebSocketTicket"),
      );

  const authenticateHttpRequest: EnvironmentAuth["Service"]["authenticateHttpRequest"] = Effect.fn(
    "EnvironmentAuth.authenticateHttpRequest",
  )(
    function* (request, options) {
      return yield* authenticateRequest(request, options);
    },
    (effect, request) =>
      effect.pipe(backOffRejectedCredential(request), Effect.tapError(recordRejection(request))),
  );

  const grantWebAccess: EnvironmentAuth["Service"]["grantWebAccess"] = Effect.fn(
    "EnvironmentAuth.grantWebAccess",
  )(
    function* (_request, proof) {
      const { session, certify } = yield* authenticateProof(proof, { purpose: "token" });
      const issued = yield* sessions
        .issueWebSocketToken(session.sessionId, { audience: "web", ttl: WEB_ACCESS_TTL })
        .pipe(Effect.mapError((cause) => new ServerAuthWebSocketTokenIssueError({ cause })));
      const grant = {
        accessToken: issued.token,
        expiresInSeconds: Duration.toSeconds(WEB_ACCESS_TTL),
      };
      return { ...grant, check: certify(grant) };
    },
    (effect, request) =>
      effect.pipe(backOffRejectedCredential(request), Effect.tapError(recordRejection(request))),
  );

  const authenticateWebSocketUpgrade: EnvironmentAuth["Service"]["authenticateWebSocketUpgrade"] =
    Effect.fn("EnvironmentAuth.authenticateWebSocketUpgrade")(
      function* (request: HttpServerRequest.HttpServerRequest, use: AuthWebSocketTicketUse) {
        const url = requestUrl(request);
        if (Option.isSome(url)) {
          const query = yield* decodeWebSocketUpgradeQuery(
            Object.fromEntries(url.value.searchParams),
          ).pipe(Effect.orDie);
          if (query.wsProof !== undefined) {
            // A proof in the address says nothing about a body, so anything that sends one proves
            // the whole request instead.
            if (request.method !== "GET") {
              return yield* new ServerAuthInvalidCredentialError({
                diagnostic: "This request needs a proof that covers its body.",
                proofNeeded: "proof_required",
              });
            }
            const proof = Redacted.value(query.wsProof);
            const { session } = yield* authenticateProof(proof, {
              purpose: "socket",
              socket: use,
              method: request.method,
              target: rawRequestTarget(request),
            });
            return session;
          }
          const websocketTicket = query.wsTicket && Redacted.value(query.wsTicket);
          if (websocketTicket && websocketTicket.trim().length > 0) {
            const session = yield* sessions
              .verifyWebSocketToken(websocketTicket)
              .pipe(mapSessionVerificationErrors, Effect.flatMap(rejectMcpClientAudience));
            if (session.audience !== undefined && session.audience !== use) {
              return yield* new ServerAuthInvalidCredentialError({
                diagnostic: `WebSocket ticket was issued for the ${session.audience} route.`,
                sessionId: session.sessionId,
              });
            }
            if (session.proofKeyThumbprint) {
              // WebSocket clients cannot set headers, so the proof travels in the query.
              // The proof hashes the ticket; consuming its jti prevents replay after first use.
              // Only encrypted transport prevents an active interceptor from racing that use.
              const proof = request.headers.dpop ?? (query.dpop && Redacted.value(query.dpop));
              if (!proof) {
                return yield* new ServerAuthInvalidCredentialError({
                  diagnostic: "DPoP-bound WebSocket ticket requires a DPoP proof.",
                  dpopFailureReason: "invalid_proof",
                  sessionId: session.sessionId,
                });
              }
              yield* verifyRequestDpopProof({
                request,
                proof,
                expectedThumbprint: session.proofKeyThumbprint,
                expectedAccessToken: websocketTicket,
              }).pipe(
                Effect.provideService(ServerSecretStore.ServerSecretStore, secretStore),
                Effect.provideService(Digest.Digest, digest),
                attributeToSession(session.sessionId),
              );
            }
            return {
              sessionId: session.sessionId,
              subject: session.subject,
              method: session.method,
              scopes: session.scopes,
              ...(session.proofKeyThumbprint
                ? { proofKeyThumbprint: session.proofKeyThumbprint }
                : {}),
              ...(session.expiresAt ? { expiresAt: session.expiresAt } : {}),
            };
          }
        }

        return yield* authenticateRequest(request);
      },
      (effect, request) =>
        effect.pipe(backOffRejectedCredential(request), Effect.tapError(recordRejection(request))),
    );

  const authenticateMcpClient: EnvironmentAuth["Service"]["authenticateMcpClient"] = (request) =>
    authenticateMcpClientCredential(request).pipe(
      backOffRejectedCredential(request),
      Effect.tapError(recordRejection(request)),
      Effect.withSpan("EnvironmentAuth.authenticateMcpClient"),
    );

  const authenticateMcpClientCredential = (
    request: HttpServerRequest.HttpServerRequest,
  ): Effect.Effect<McpClientSession, ServerAuthCredentialError | ServerAuthInternalError> => {
    const token = parseBearerToken(request);
    if (token === null) return Effect.fail(new ServerAuthMissingCredentialError({}));
    return sessions.verify(token).pipe(
      mapSessionVerificationErrors,
      Effect.flatMap((session) =>
        isMcpClientSubject(session.subject) && session.method === "bearer-access-token"
          ? Effect.succeed({
              sessionId: session.sessionId,
              ...(session.subject.startsWith(MCP_CLIENT_IDENTITY_PREFIX) && {
                postingIdentity: session.subject.slice(MCP_CLIENT_IDENTITY_PREFIX.length),
              }),
              label: session.client.label ?? "MCP client",
              access: session.scopes.includes(AuthChannelsPostScope)
                ? "post-to-feeds"
                : session.scopes.includes(AuthOrchestrationOperateScope)
                  ? (session.runtimeModeCeiling ?? "approval-required")
                  : "read-only",
              ...(session.scopes.includes(AuthChannelsPostScope) && {
                feedChannels: session.feedChannels ?? [],
              }),
              peerLink: session.peerLink === true,
              ...(session.peerLink === true &&
                peerLinkSubjectEnvironmentId(session.subject) !== undefined && {
                  peerEnvironmentId: peerLinkSubjectEnvironmentId(session.subject)!,
                }),
            } satisfies McpClientSession)
          : Effect.fail(
              new ServerAuthInvalidCredentialError({
                diagnostic: "Only MCP client sessions are accepted here.",
                sessionId: session.sessionId,
              }),
            ),
      ),
      Effect.withSpan("EnvironmentAuth.authenticateMcpClient"),
    );
  };

  const issueMcpClientSession: EnvironmentAuth["Service"]["issueMcpClientSession"] = (input) =>
    sessions
      .issue({
        subject:
          input.peerLink && input.peerEnvironmentId
            ? peerLinkSubject(
                input.peerEnvironmentId,
                input.access === "post-to-feeds" ? (input.feedGrantCodeId ?? "none") : undefined,
              )
            : input.postingIdentity === undefined
              ? MCP_CLIENT_SUBJECT
              : `${MCP_CLIENT_IDENTITY_PREFIX}${input.postingIdentity}`,
        replaceActiveForSubjectAndMethod: input.peerLink && input.peerEnvironmentId !== undefined,
        method: "bearer-access-token",
        scopes: mcpClientScopes(input.access),
        ttl: MCP_CLIENT_SESSION_TTL,
        ...(input.access === "read-only" || input.access === "post-to-feeds"
          ? {}
          : { runtimeModeCeiling: input.access }),
        ...(input.access === "post-to-feeds" ? { feedChannels: input.feedChannels ?? [] } : {}),
        peerLink: input.peerLink,
        // Only a link that relinking replaces extends; without an environment id, old sessions stay behind.
        extendsOnUse: input.peerLink && input.peerEnvironmentId !== undefined,
        client: { ...input.client, label: input.label, deviceType: "bot" },
      })
      .pipe(
        Effect.map((issued) => ({
          sessionId: issued.sessionId,
          token: issued.token,
          expiresAt: issued.expiresAt,
        })),
        Effect.mapError((cause) => new ServerAuthSessionTokenIssueError({ cause })),
        Effect.withSpan("EnvironmentAuth.issueMcpClientSession"),
      );

  const revokeMcpClientToken: EnvironmentAuth["Service"]["revokeMcpClientToken"] = (token) =>
    sessions.verify(token).pipe(
      Effect.asSome,
      Effect.catchIf(SessionStore.isSessionCredentialInvalidError, () => Effect.succeedNone),
      Effect.flatMap((session) =>
        Option.isSome(session) &&
        isMcpClientSubject(session.value.subject) &&
        session.value.method === "bearer-access-token"
          ? sessions.revoke(session.value.sessionId).pipe(Effect.asVoid)
          : Effect.void,
      ),
      Effect.mapError((cause) => new ServerAuthSessionRevocationError({ cause })),
      Effect.withSpan("EnvironmentAuth.revokeMcpClientToken"),
    );

  const setClientFeedChannels: EnvironmentAuth["Service"]["setClientFeedChannels"] = (
    sessionId,
    feedChannels,
  ) =>
    sessions.setFeedChannels(sessionId, feedChannels).pipe(
      Effect.mapError((cause) => new ServerAuthClientFeedChannelsError({ cause })),
      Effect.withSpan("EnvironmentAuth.setClientFeedChannels"),
    );

  const consumeMcpApprovalCode: EnvironmentAuth["Service"]["consumeMcpApprovalCode"] = (
    code,
    access,
  ) =>
    resolveBootstrapGrant(code.trim(), {
      requiredScopes: mcpClientScopes(access),
      mcpApproval: access,
    }).pipe(
      Effect.catchTags({
        ServerAuthInvalidCredentialError: () =>
          Effect.fail(new ServerAuthMcpApprovalCodeError({ reason: "unknown_or_used" })),
        ServerAuthScopeNotGrantedError: () =>
          Effect.fail(new ServerAuthMcpApprovalCodeError({ reason: "insufficient_scope" })),
      }),
      Effect.flatMap((grant): Effect.Effect<McpApprovalGrant, ServerAuthMcpApprovalCodeError> => {
        if (grant.method !== "one-time-token" && grant.method !== "reusable-dev-token") {
          return Effect.fail(new ServerAuthMcpApprovalCodeError({ reason: "not_a_pairing_code" }));
        }
        const level = mcpApprovalLevel(grant.subject) ?? access;
        if (level !== "post-to-feeds") return Effect.succeed({ access: level });
        // Its name and feeds come from whoever issued the code, never from the client.
        return grant.feedChannels === undefined ||
          !isFeedGrantName(grant.label) ||
          grant.pairingLinkId === undefined
          ? Effect.fail(new ServerAuthMcpApprovalCodeError({ reason: "insufficient_scope" }))
          : Effect.succeed({
              access: level,
              feedGrant: {
                label: grant.label,
                feedChannels: grant.feedChannels,
                codeId: grant.pairingLinkId,
              },
            });
      }),
      Effect.withSpan("EnvironmentAuth.consumeMcpApprovalCode"),
    );

  yield* revokePairedClientsThePolicyDisallows(managedPolicy, {
    sessions,
    pairingLinks: bootstrapCredentials,
  });

  return EnvironmentAuth.of({
    getDescriptor: Effect.fn("EnvironmentAuth.getDescriptor")(function () {
      return Effect.succeed(descriptor);
    }),
    getSessionState,
    createBrowserSession,
    exchangeBootstrapCredentialForAccessToken,
    createPairingLink,
    issuePairingCredential,
    issueStartupPairingCredential,
    listPairingLinks,
    revokePairingLink,
    issueSession,
    listSessions,
    revokeSession,
    awaitSessionEnd,
    listClientSessions,
    revokeClientSession,
    revokeOtherClientSessions,
    setClientFeedChannels,
    revokeMcpClientToken,
    authenticateHttpRequest,
    grantWebAccess,
    authenticateWebSocketUpgrade,
    issueWebSocketTicket,
    issueStartupPairingUrl,
    authenticateMcpClient,
    issueMcpClientSession,
    consumeMcpApprovalCode,
  });
});

const isMcpClientAccess = Schema.is(AuthMcpClientAccess);
const isFeedGrantName = Schema.is(FeedGrantName);

/** The level an approval code's subject names, or undefined for any other code. */
const mcpApprovalLevel = (subject: string): AuthMcpClientAccess | undefined => {
  const level = subject.startsWith(MCP_APPROVAL_SUBJECT_PREFIX)
    ? subject.slice(MCP_APPROVAL_SUBJECT_PREFIX.length)
    : undefined;
  return isMcpClientAccess(level) ? level : undefined;
};

/** Subject of sessions and links a pairing link created. */
const LINK_PAIRED_SUBJECT = "one-time-token";

/**
 * Revokes sessions and unused links from pairing the policy no longer allows, so a policy rolled
 * out to a machine that already had phones paired takes effect on the next start.
 */
const revokePairedClientsThePolicyDisallows = Effect.fn(
  "EnvironmentAuth.revokePairedClientsThePolicyDisallows",
)(function* (
  policy: ManagedPolicy.ManagedPolicy["Service"],
  stores: {
    readonly sessions: SessionStore.SessionStore["Service"];
    readonly pairingLinks: PairingGrantStore.PairingGrantStore["Service"];
  },
) {
  const remoteAllowed = ManagedLimits.allowsRemoteClients(policy);
  const disallowed = new Set<string>();
  if (!remoteAllowed) disallowed.add(LINK_PAIRED_SUBJECT);
  if (disallowed.size === 0) return;
  const sessions = (yield* stores.sessions.listActive()).filter(
    (session) =>
      disallowed.has(session.subject) ||
      // The startup link also pairs browsers on this machine; only a device elsewhere goes. A
      // session with no address, such as one paired through tailcat, is not known to be local.
      (!remoteAllowed &&
        session.subject === INTERNAL_ADMINISTRATIVE_BOOTSTRAP_SUBJECT &&
        (session.client.ipAddress === undefined || !isLocalLoopbackHost(session.client.ipAddress))),
  );
  const links = (yield* stores.pairingLinks.listActive()).filter(
    (link) =>
      disallowed.has(link.subject) ||
      // Approval codes let an agent elsewhere sign in, as plain codes do.
      (!remoteAllowed && link.subject.startsWith(MCP_APPROVAL_SUBJECT_PREFIX)),
  );
  yield* Effect.forEach(sessions, (session) => stores.sessions.revoke(session.sessionId), {
    discard: true,
  });
  yield* Effect.forEach(links, (link) => stores.pairingLinks.revoke(link.id), { discard: true });
  if (sessions.length > 0 || links.length > 0) {
    yield* Effect.logInfo("Revoked clients the managed policy does not allow.", {
      sessions: sessions.length,
      pairingLinks: links.length,
    });
  }
});

export const layer = Layer.effect(EnvironmentAuth, make).pipe(
  Layer.provideMerge(AuthAttemptBackoff.layer),
  Layer.provideMerge(PairingGrantStore.layer),
  Layer.provideMerge(Layer.mergeAll(SessionStore.layer, ServerProofs.layer)),
  Layer.provideMerge(EnvironmentAuthPolicy.layer),
);

const layerStorage = Layer.mergeAll(ServerSecretStore.layer, SqlitePersistence.layerCliConfig);

export const layerRuntime = layer.pipe(
  Layer.provideMerge(ManagedPolicy.layer),
  Layer.provideMerge(layerStorage),
  Layer.provideMerge(ServerEnvironment.layerIdentity),
);
