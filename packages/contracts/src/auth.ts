import * as Schema from "effect/Schema";
import * as HttpApiSchema from "effect/http-api/HttpApiSchema";

import {
  AuthSessionId,
  EnvironmentId,
  ForwardCompatibleArray,
  ClientSurface,
  ClientWebDeployment,
  TrimmedNonEmptyString,
  LiteralsWithLegacy,
} from "./baseSchemas.ts";
import { RuntimeMode } from "./providerPolicy.ts";
import { FeedPostChannels } from "./channels.ts";

export const ServerAuthPolicy = Schema.Literals([
  "desktop-managed-local",
  "loopback-browser",
  "remote-reachable",
  "unsafe-no-auth",
]);
export type ServerAuthPolicy = typeof ServerAuthPolicy.Type;

export const ServerAuthBootstrapMethod = Schema.Literals(["desktop-bootstrap", "one-time-token"]);
export type ServerAuthBootstrapMethod = typeof ServerAuthBootstrapMethod.Type;

export const ServerAuthSessionMethod = Schema.Literals([
  "browser-session-cookie",
  "bearer-access-token",
  "dpop-access-token",
]);
export type ServerAuthSessionMethod = typeof ServerAuthSessionMethod.Type;

export const AuthOrchestrationReadScope = "orchestration:read" as const;
export const AuthOrchestrationOperateScope = "orchestration:operate" as const;
export const AuthSettingsWriteScope = "settings:write" as const;
export const AuthProvidersManageScope = "providers:manage" as const;
export const AuthEnvironmentMaintainScope = "environment:maintain" as const;
export const AuthPreviewOperateScope = "preview:operate" as const;
export const AuthDiagnosticsReadScope = "diagnostics:read" as const;
export const AuthTerminalReadScope = "terminal:read" as const;
export const AuthTerminalOperateScope = "terminal:operate" as const;
export const AuthSourceControlWriteScope = "source-control:write" as const;
export const AuthFilesystemReadScope = "filesystem:read" as const;
export const AuthFilesystemWriteScope = "filesystem:write" as const;
/** Retained for decoding existing credentials; grants no current RPC access. */
const AuthReviewWriteScope = "review:write" as const;
export const AuthAccessReadScope = "access:read" as const;
export const AuthAccessWriteScope = "access:write" as const;
/**
 * Lets an outside agent or linked environment post to the feeds its grant names, through
 * `weave_channel_post` on `/mcp`, and nothing else. No RPC method requires it.
 */
export const AuthChannelsPostScope = "channels:post" as const;
/** Retained for decoding credentials issued for T3 Connect; grant no current access. */
const AuthRelayReadScope = "relay:read" as const;
const AuthRelayWriteScope = "relay:write" as const;
const retiredScopes = new Set<string>([
  AuthReviewWriteScope,
  AuthRelayReadScope,
  AuthRelayWriteScope,
]);
export const AuthEnvironmentScope = Schema.Literals([
  AuthOrchestrationReadScope,
  AuthOrchestrationOperateScope,
  AuthSettingsWriteScope,
  AuthProvidersManageScope,
  AuthEnvironmentMaintainScope,
  AuthPreviewOperateScope,
  AuthDiagnosticsReadScope,
  AuthTerminalReadScope,
  AuthTerminalOperateScope,
  AuthFilesystemReadScope,
  AuthFilesystemWriteScope,
  AuthReviewWriteScope,
  AuthSourceControlWriteScope,
  AuthAccessReadScope,
  AuthAccessWriteScope,
  AuthRelayReadScope,
  AuthRelayWriteScope,
  AuthChannelsPostScope,
]);
export type AuthEnvironmentScope = typeof AuthEnvironmentScope.Type;
export const AuthEnvironmentScopes = Schema.Array(AuthEnvironmentScope);
export type AuthEnvironmentScopes = typeof AuthEnvironmentScopes.Type;

export const AuthGrantScope = Schema.Literals(
  AuthEnvironmentScope.literals.filter((scope) => !retiredScopes.has(scope)),
);
export type AuthGrantScope = typeof AuthGrantScope.Type;
export const AuthGrantScopes = Schema.Array(AuthGrantScope);
export type AuthGrantScopes = typeof AuthGrantScopes.Type;

const legacyScopes = new Set<AuthEnvironmentScope>([
  AuthOrchestrationReadScope,
  AuthOrchestrationOperateScope,
  AuthTerminalOperateScope,
  AuthReviewWriteScope,
  AuthAccessReadScope,
  AuthAccessWriteScope,
  AuthRelayReadScope,
  AuthRelayWriteScope,
]);

export function authScopeResponse(scopes: ReadonlyArray<AuthEnvironmentScope>) {
  return { scopes: scopes.filter((scope) => legacyScopes.has(scope)), permissions: scopes };
}

const authScopeResponseFields = {
  scopes: AuthEnvironmentScopes,
  permissions: Schema.optionalKey(ForwardCompatibleArray(AuthEnvironmentScope)),
};

// Client-only fallback for old servers. Servers never expand grants; empty permissions grant nothing.
const legacyParents: Partial<Record<AuthEnvironmentScope, AuthEnvironmentScope>> = {
  [AuthFilesystemReadScope]: AuthOrchestrationReadScope,
  [AuthDiagnosticsReadScope]: AuthOrchestrationReadScope,
  [AuthSettingsWriteScope]: AuthOrchestrationOperateScope,
  [AuthProvidersManageScope]: AuthOrchestrationOperateScope,
  [AuthEnvironmentMaintainScope]: AuthOrchestrationOperateScope,
  [AuthPreviewOperateScope]: AuthOrchestrationOperateScope,
  [AuthSourceControlWriteScope]: AuthOrchestrationOperateScope,
  [AuthFilesystemWriteScope]: AuthOrchestrationOperateScope,
  [AuthTerminalReadScope]: AuthTerminalOperateScope,
  [AuthChannelsPostScope]: AuthOrchestrationOperateScope,
};

/** Keep permission denials decodable by clients with the original scope enum. */
export function authScopeRequiredResponse(requiredPermission: AuthEnvironmentScope) {
  return {
    requiredScope: legacyParents[requiredPermission] ?? requiredPermission,
    requiredPermission,
  };
}

export interface SessionGrantInput {
  readonly authenticated: boolean;
  readonly scopes?: ReadonlyArray<AuthEnvironmentScope> | undefined;
  readonly permissions?: ReadonlyArray<AuthEnvironmentScope> | undefined;
  readonly auth?: { readonly serverUpdateScope?: string | undefined } | undefined;
}

export function sessionGrantsScope(
  session: SessionGrantInput,
  scope: AuthEnvironmentScope,
): boolean {
  if (!session.authenticated) return false;
  if (session.permissions !== undefined) return session.permissions.includes(scope);
  if (session.scopes?.includes(scope)) return true;
  if (session.auth?.serverUpdateScope !== undefined) return false;
  const parent = legacyParents[scope];
  return parent !== undefined && session.scopes?.includes(parent) === true;
}

// `orchestration:read` alone is still how a read-only client is paired today, so it cannot mark a
// grant as old; the host-file and diagnostics reads it lost explain themselves where they are used.
const legacyOperateParents = new Set<AuthEnvironmentScope>(
  Object.values(legacyParents).filter((parent) => parent !== AuthOrchestrationReadScope),
);

/** Whether a session's grant predates the split permissions and lost access in it. */
export function sessionHasLegacyPermissions(session: SessionGrantInput): boolean {
  const permissions = session.permissions;
  return (
    session.authenticated &&
    permissions !== undefined &&
    permissions.every((scope) => legacyScopes.has(scope)) &&
    permissions.some((scope) => legacyOperateParents.has(scope))
  );
}

// Shell and full-access agent scopes already confer access authority.
export const AuthStandardClientScopes = [
  AuthOrchestrationReadScope,
  AuthOrchestrationOperateScope,
  AuthSettingsWriteScope,
  AuthProvidersManageScope,
  AuthEnvironmentMaintainScope,
  AuthPreviewOperateScope,
  AuthDiagnosticsReadScope,
  AuthTerminalReadScope,
  AuthTerminalOperateScope,
  AuthSourceControlWriteScope,
  AuthFilesystemReadScope,
  AuthFilesystemWriteScope,
  AuthAccessReadScope,
  AuthAccessWriteScope,
] as const;

export const AuthTokenExchangeGrantType =
  "urn:ietf:params:oauth:grant-type:token-exchange" as const;
export const AuthAccessTokenType = "urn:ietf:params:oauth:token-type:access_token" as const;
export const AuthEnvironmentBootstrapTokenType =
  "urn:weave:params:oauth:token-type:environment-bootstrap" as const;

export const ServerAuthDescriptor = Schema.Struct({
  policy: ServerAuthPolicy,
  bootstrapMethods: Schema.Array(ServerAuthBootstrapMethod),
  sessionMethods: Schema.Array(ServerAuthSessionMethod),
  sessionCookieName: TrimmedNonEmptyString,
  /** Older servers omit this and authorize self-updates with orchestration:operate. */
  serverUpdateScope: Schema.optionalKey(Schema.Literal(AuthEnvironmentMaintainScope)),
});
export type ServerAuthDescriptor = typeof ServerAuthDescriptor.Type;

export const AuthBrowserSessionRequest = Schema.Struct({
  credential: TrimmedNonEmptyString,
});
export type AuthBrowserSessionRequest = typeof AuthBrowserSessionRequest.Type;

export const AuthBrowserSessionResult = Schema.Struct({
  authenticated: Schema.Literal(true),
  ...authScopeResponseFields,
  sessionMethod: ServerAuthSessionMethod,
  expiresAt: Schema.DateTimeUtc,
});
export type AuthBrowserSessionResult = typeof AuthBrowserSessionResult.Type;

export const AuthClientMetadataDeviceType = Schema.Literals([
  "desktop",
  "mobile",
  "tablet",
  "bot",
  "unknown",
]);
export type AuthClientMetadataDeviceType = typeof AuthClientMetadataDeviceType.Type;

export const AuthClientPresentationMetadata = Schema.Struct({
  label: Schema.optionalKey(TrimmedNonEmptyString),
  deviceType: Schema.optionalKey(AuthClientMetadataDeviceType),
  os: Schema.optionalKey(TrimmedNonEmptyString),
  osMajorVersion: Schema.optionalKey(Schema.Int),
  deviceModel: Schema.optionalKey(TrimmedNonEmptyString),
  surface: Schema.optionalKey(ClientSurface),
  webDeployment: Schema.optionalKey(ClientWebDeployment),
  browser: Schema.optionalKey(TrimmedNonEmptyString),
  appVersion: Schema.optionalKey(TrimmedNonEmptyString),
});
export type AuthClientPresentationMetadata = typeof AuthClientPresentationMetadata.Type;

/**
 * Asks a server to prove that it issued a saved sign-in. `session` is the sign-in's readable part,
 * and `check` shows that the asker holds the rest, which is never sent. The server refuses every
 * question it does not accept in the same way, so nothing here says which part it checks.
 */
export const AuthServerProofRequest = Schema.Struct({
  versions: Schema.Array(Schema.Number),
  session: Schema.String,
  clientNonce: Schema.String,
  check: Schema.String,
});
export type AuthServerProofRequest = typeof AuthServerProofRequest.Type;

/** The session's state is inside `proof`, not beside it; see `@weave/shared/serverProof`. */
export const AuthServerProofResult = Schema.Struct({
  version: Schema.Number,
  serverNonce: Schema.String.check(Schema.isPattern(/^[\w.-]{1,256}$/)),
  proof: Schema.String.check(Schema.isPattern(/^[\w-]{43}$/)),
});
export type AuthServerProofResult = typeof AuthServerProofResult.Type;

/** One use of a server's answer, made with `makeServerProofUse` for a token. */
export const AuthServerProofTokenRequest = Schema.Struct({ proof: Schema.String });
export type AuthServerProofTokenRequest = typeof AuthServerProofTokenRequest.Type;

/** A token for ordinary web requests. `check` shows that the server that proved itself granted it. */
export const AuthServerProofTokenResult = Schema.Struct({
  accessToken: TrimmedNonEmptyString,
  expiresInSeconds: Schema.Int,
  check: Schema.String.check(Schema.isPattern(/^[\w-]{43}$/)),
});
export type AuthServerProofTokenResult = typeof AuthServerProofTokenResult.Type;

export const AuthTokenExchangeRequest = Schema.Struct({
  grant_type: Schema.Literal(AuthTokenExchangeGrantType),
  subject_token: TrimmedNonEmptyString,
  // Clients from before the Weave rename send the urn:t3 name.
  subject_token_type: LiteralsWithLegacy([AuthEnvironmentBootstrapTokenType], {
    "urn:t3:params:oauth:token-type:environment-bootstrap": AuthEnvironmentBootstrapTokenType,
  }),
  requested_token_type: Schema.Literal(AuthAccessTokenType),
  scope: Schema.optionalKey(TrimmedNonEmptyString),
  client_label: Schema.optionalKey(TrimmedNonEmptyString),
  client_device_type: Schema.optionalKey(AuthClientMetadataDeviceType),
  client_os: Schema.optionalKey(TrimmedNonEmptyString),
}).pipe(HttpApiSchema.asFormUrlEncoded());
export type AuthTokenExchangeRequest = typeof AuthTokenExchangeRequest.Type;

export const AuthAccessTokenResult = Schema.Struct({
  access_token: TrimmedNonEmptyString,
  issued_token_type: Schema.Literal(AuthAccessTokenType),
  token_type: Schema.Literals(["Bearer", "DPoP"]),
  expires_in: Schema.Number,
  scope: TrimmedNonEmptyString,
});
export type AuthAccessTokenResult = typeof AuthAccessTokenResult.Type;

export const AuthWebSocketTicketResult = Schema.Struct({
  ticket: Schema.RedactedFromValue(TrimmedNonEmptyString),
  expiresAt: Schema.DateTimeUtc,
});
export type AuthWebSocketTicketResult = typeof AuthWebSocketTicketResult.Type;

/**
 * Media routes share a ticket across requests; RPC uses a separate ticket.
 * Use a path segment so the DPoP mint proof covers it; `htu` excludes query parameters,
 * which could be stripped to change the ticket's use.
 * Older clients mint at the bare path and receive tickets valid for either use.
 */
export const AuthWebSocketTicketUse = Schema.Literals(["rpc", "media"]);
export type AuthWebSocketTicketUse = typeof AuthWebSocketTicketUse.Type;

export const AuthWebSocketTicketParams = Schema.Struct({ use: AuthWebSocketTicketUse });

export const AuthMcpClientAccess = Schema.Literals([
  "read-only",
  "approval-required",
  "auto-accept-edits",
  "auto",
  "full-access",
  "post-to-feeds",
]);
export type AuthMcpClientAccess = typeof AuthMcpClientAccess.Type;

/** The scopes an agent session gets for an access level, and a pairing code must carry. */
export const mcpClientScopes = (access: AuthMcpClientAccess): ReadonlyArray<AuthGrantScope> =>
  access === "post-to-feeds"
    ? [AuthChannelsPostScope]
    : access === "read-only"
      ? [AuthOrchestrationReadScope]
      : access === "full-access"
        ? [
            AuthOrchestrationReadScope,
            AuthOrchestrationOperateScope,
            AuthSettingsWriteScope,
            AuthSourceControlWriteScope,
          ]
        : [AuthOrchestrationReadScope, AuthOrchestrationOperateScope];

/** The random part of a one-time pairing code: this many characters from this alphabet. */
export const PAIRING_CODE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
export const PAIRING_CODE_LENGTH = 12;

const MCP_APPROVAL_CODE_PREFIXES = {
  "read-only": "READ",
  "approval-required": "SUPERVISED",
  "auto-accept-edits": "EDITS",
  auto: "AUTO",
  "full-access": "FULL",
  "post-to-feeds": "FEEDS",
} as const satisfies Record<AuthMcpClientAccess, string>;

const MCP_APPROVAL_CODE_PATTERN = new RegExp(
  `^(${Object.values(MCP_APPROVAL_CODE_PREFIXES).join("|")})-([${PAIRING_CODE_ALPHABET}]{${PAIRING_CODE_LENGTH}})$`,
  "i",
);

/** A pairing code that approves one agent sign-in at `access`, such as `AUTO-Q8RZ3NWD5KTC`. */
export const mcpApprovalCode = (access: AuthMcpClientAccess, token: string): string =>
  `${MCP_APPROVAL_CODE_PREFIXES[access]}-${token}`;

/** The level a code approves and the code as issued, or undefined for any other code. */
export function parseMcpApprovalCode(
  code: string,
): { readonly access: AuthMcpClientAccess; readonly code: string } | undefined {
  const match = MCP_APPROVAL_CODE_PATTERN.exec(code.trim());
  if (match === null) return undefined;
  const prefix = match[1]!.toUpperCase();
  const access = AuthMcpClientAccess.literals.find(
    (level) => MCP_APPROVAL_CODE_PREFIXES[level] === prefix,
  );
  return access && { access, code: mcpApprovalCode(access, match[2]!.toUpperCase()) };
}

export const AuthPairingCredentialResult = Schema.Struct({
  id: TrimmedNonEmptyString,
  credential: TrimmedNonEmptyString,
  label: Schema.optionalKey(TrimmedNonEmptyString),
  expiresAt: Schema.DateTimeUtc,
  /** Set when the code approves one agent sign-in at this level. Older servers omit it. */
  access: Schema.optionalKey(AuthMcpClientAccess),
  /** The feeds a Post-to-feeds code allows. */
  feedChannels: Schema.optionalKey(FeedPostChannels),
});
export type AuthPairingCredentialResult = typeof AuthPairingCredentialResult.Type;

export const AuthClientMetadata = Schema.Struct({
  label: Schema.optionalKey(TrimmedNonEmptyString),
  ipAddress: Schema.optionalKey(TrimmedNonEmptyString),
  userAgent: Schema.optionalKey(TrimmedNonEmptyString),
  deviceType: AuthClientMetadataDeviceType,
  os: Schema.optionalKey(TrimmedNonEmptyString),
  browser: Schema.optionalKey(TrimmedNonEmptyString),
});
export type AuthClientMetadata = typeof AuthClientMetadata.Type;

export const AuthPairingLink = Schema.Struct({
  id: TrimmedNonEmptyString,
  ...authScopeResponseFields,
  subject: TrimmedNonEmptyString,
  label: Schema.optionalKey(TrimmedNonEmptyString),
  createdAt: Schema.DateTimeUtc,
  expiresAt: Schema.DateTimeUtc,
});
export type AuthPairingLink = typeof AuthPairingLink.Type;

export const AuthClientSession = Schema.Struct({
  sessionId: AuthSessionId,
  subject: TrimmedNonEmptyString,
  ...authScopeResponseFields,
  /** The feeds a Post-to-feeds sign-in or link may post to. Absent at every other level. */
  feedChannels: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
  method: ServerAuthSessionMethod,
  client: AuthClientMetadata,
  issuedAt: Schema.DateTimeUtc,
  expiresAt: Schema.DateTimeUtc,
  lastConnectedAt: Schema.NullOr(Schema.DateTimeUtc),
  connected: Schema.Boolean,
  current: Schema.Boolean,
});
export type AuthClientSession = typeof AuthClientSession.Type;

export const AuthAccessSnapshot = Schema.Struct({
  pairingLinks: Schema.Array(AuthPairingLink),
  clientSessions: Schema.Array(AuthClientSession),
});
export type AuthAccessSnapshot = typeof AuthAccessSnapshot.Type;

export const AuthAccessStreamSnapshotEvent = Schema.Struct({
  version: Schema.Literal(1),
  revision: Schema.Number,
  type: Schema.Literal("snapshot"),
  payload: AuthAccessSnapshot,
});
export type AuthAccessStreamSnapshotEvent = typeof AuthAccessStreamSnapshotEvent.Type;

export const AuthAccessStreamPairingLinkUpsertedEvent = Schema.Struct({
  version: Schema.Literal(1),
  revision: Schema.Number,
  type: Schema.Literal("pairingLinkUpserted"),
  payload: AuthPairingLink,
});
export type AuthAccessStreamPairingLinkUpsertedEvent =
  typeof AuthAccessStreamPairingLinkUpsertedEvent.Type;

export const AuthAccessStreamPairingLinkRemovedEvent = Schema.Struct({
  version: Schema.Literal(1),
  revision: Schema.Number,
  type: Schema.Literal("pairingLinkRemoved"),
  payload: Schema.Struct({
    id: TrimmedNonEmptyString,
  }),
});
export type AuthAccessStreamPairingLinkRemovedEvent =
  typeof AuthAccessStreamPairingLinkRemovedEvent.Type;

export class AuthAccessStreamError extends Schema.TaggedError<AuthAccessStreamError>()(
  "AuthAccessStreamError",
  {
    message: Schema.String,
  },
) {}

export class EnvironmentAuthorizationError extends Schema.TaggedError<EnvironmentAuthorizationError>()(
  "EnvironmentAuthorizationError",
  {
    message: Schema.String,
    requiredScope: AuthEnvironmentScope,
    requiredPermission: Schema.optionalKey(Schema.String),
  },
) {}

export const AuthAccessStreamClientUpsertedEvent = Schema.Struct({
  version: Schema.Literal(1),
  revision: Schema.Number,
  type: Schema.Literal("clientUpserted"),
  payload: AuthClientSession,
});
export type AuthAccessStreamClientUpsertedEvent = typeof AuthAccessStreamClientUpsertedEvent.Type;

export const AuthAccessStreamClientRemovedEvent = Schema.Struct({
  version: Schema.Literal(1),
  revision: Schema.Number,
  type: Schema.Literal("clientRemoved"),
  payload: Schema.Struct({
    sessionId: AuthSessionId,
  }),
});
export type AuthAccessStreamClientRemovedEvent = typeof AuthAccessStreamClientRemovedEvent.Type;

export const AuthAccessStreamEvent = Schema.Union([
  AuthAccessStreamSnapshotEvent,
  AuthAccessStreamPairingLinkUpsertedEvent,
  AuthAccessStreamPairingLinkRemovedEvent,
  AuthAccessStreamClientUpsertedEvent,
  AuthAccessStreamClientRemovedEvent,
]);
export type AuthAccessStreamEvent = typeof AuthAccessStreamEvent.Type;

export const AuthRevokePairingLinkInput = Schema.Struct({
  id: TrimmedNonEmptyString,
});
export type AuthRevokePairingLinkInput = typeof AuthRevokePairingLinkInput.Type;

export const AuthRevokeClientSessionInput = Schema.Struct({
  sessionId: AuthSessionId,
});
export type AuthRevokeClientSessionInput = typeof AuthRevokeClientSessionInput.Type;

/** Replaces the feeds a Post-to-feeds sign-in or link may post to; its next post sees them. */
export const AuthSetClientFeedChannelsInput = Schema.Struct({
  sessionId: AuthSessionId,
  feedChannels: FeedPostChannels,
});
export type AuthSetClientFeedChannelsInput = typeof AuthSetClientFeedChannelsInput.Type;

const postsToFeeds = (input: {
  readonly scopes?: ReadonlyArray<AuthGrantScope>;
  readonly access?: AuthMcpClientAccess;
}) => input.access === "post-to-feeds" || input.scopes?.includes(AuthChannelsPostScope) === true;

/** The name a Post-to-feeds grant's posts carry, such as `Sam's agents`. Set by its issuer. */
export const FeedGrantName = TrimmedNonEmptyString.check(Schema.isMaxLength(256));

export const AuthCreatePairingCredentialInput = Schema.Struct({
  /** For a Post-to-feeds code, its `FeedGrantName`. */
  label: Schema.optionalKey(FeedGrantName),
  scopes: Schema.optionalKey(AuthGrantScopes),
  /** Binds the code to one agent sign-in at this level. The server derives the scopes from it. */
  access: Schema.optionalKey(AuthMcpClientAccess),
  /** The feeds a Post-to-feeds code allows; required with it and refused at any other level. */
  feedChannels: Schema.optionalKey(FeedPostChannels),
}).check(
  Schema.makeFilter(
    (input) =>
      postsToFeeds(input)
        ? input.feedChannels !== undefined &&
          input.label !== undefined &&
          (input.scopes === undefined ||
            (input.scopes.length === 1 && input.scopes[0] === AuthChannelsPostScope))
        : input.feedChannels === undefined,
    {
      expected:
        "a Post-to-feeds code with a name, its feeds and no other scope, or another code without feeds",
    },
  ),
);
export type AuthCreatePairingCredentialInput = typeof AuthCreatePairingCredentialInput.Type;

export const AuthSessionState = Schema.Struct({
  authenticated: Schema.Boolean,
  auth: ServerAuthDescriptor,
  scopes: Schema.optionalKey(AuthEnvironmentScopes),
  permissions: authScopeResponseFields.permissions,
  sessionMethod: Schema.optionalKey(ServerAuthSessionMethod),
  expiresAt: Schema.optionalKey(Schema.DateTimeUtc),
});
export type AuthSessionState = typeof AuthSessionState.Type;

export const AuthMcpProtectedResourceMetadata = Schema.Struct({
  resource: Schema.String,
  authorization_servers: Schema.Array(Schema.String),
  scopes_supported: Schema.Array(AuthEnvironmentScope),
  bearer_methods_supported: Schema.Array(Schema.Literal("header")),
  resource_name: Schema.String,
});
export type AuthMcpProtectedResourceMetadata = typeof AuthMcpProtectedResourceMetadata.Type;

export const AuthMcpAuthorizationServerMetadata = Schema.Struct({
  issuer: Schema.String,
  authorization_endpoint: Schema.String,
  token_endpoint: Schema.String,
  registration_endpoint: Schema.String,
  response_types_supported: Schema.Array(Schema.Literal("code")),
  grant_types_supported: Schema.Array(Schema.Literal("authorization_code")),
  code_challenge_methods_supported: Schema.Array(Schema.Literal("S256")),
  token_endpoint_auth_methods_supported: Schema.Array(Schema.Literal("none")),
  scopes_supported: Schema.Array(AuthEnvironmentScope),
  authorization_response_iss_parameter_supported: Schema.Boolean,
});
export type AuthMcpAuthorizationServerMetadata = typeof AuthMcpAuthorizationServerMetadata.Type;

/**
 * The `software_id` another Weavewing environment registers with when it links
 * to this one. Its session is then a peer link: the work it starts here stays
 * within that link. Claiming it only ever adds limits.
 */
export const MCP_PEER_LINK_SOFTWARE_ID = "weave-peer-link";
/** The `software_id` peers registered with before the Weave rename; still a peer link. */
export const LEGACY_MCP_PEER_LINK_SOFTWARE_ID = "t3code-peer-link";
export const MCP_PEER_LINK_SUBJECT_PREFIX = "mcp-peer-link:";
/**
 * Subjects of Post-to-feeds links. A prefix of their own, so no plain link, whatever environment id
 * it claims, can ever hold the same subject as a grant's link.
 */
export const MCP_FEED_GRANT_LINK_SUBJECT_PREFIX = "mcp-feed-link:";

/**
 * A peer link's session subject. A Post-to-feeds link's names the code that granted it, so
 * relinking replaces only that grant's session: the environment id is the peer's own claim, and a
 * code handed to someone else must never replace another link that claims the same id.
 */
export const peerLinkSubject = (environmentId: string, feedGrantCodeId?: string) =>
  feedGrantCodeId === undefined
    ? `${MCP_PEER_LINK_SUBJECT_PREFIX}${environmentId}`
    : `${MCP_FEED_GRANT_LINK_SUBJECT_PREFIX}${feedGrantCodeId}:${environmentId}`;

/** The environment a peer link's subject says it speaks for, or undefined for any other subject. */
export const peerLinkSubjectEnvironmentId = (subject: string): EnvironmentId | undefined => {
  const claimed = subject.startsWith(MCP_FEED_GRANT_LINK_SUBJECT_PREFIX)
    ? subject.slice(subject.indexOf(":", MCP_FEED_GRANT_LINK_SUBJECT_PREFIX.length) + 1)
    : subject.startsWith(MCP_PEER_LINK_SUBJECT_PREFIX)
      ? subject.slice(MCP_PEER_LINK_SUBJECT_PREFIX.length)
      : "";
  return claimed.length > 0 && claimed !== subject ? EnvironmentId.make(claimed) : undefined;
};

export const AuthMcpClientRegistration = Schema.Struct({
  client_name: Schema.optionalKey(Schema.String),
  software_id: Schema.optionalKey(Schema.String),
  weave_environment_id: Schema.optionalKey(EnvironmentId),
  /** The same id as sent by peers from before the Weave rename, which older servers still read. */
  t3_environment_id: Schema.optionalKey(EnvironmentId),
  redirect_uris: Schema.optionalKey(Schema.Array(Schema.String)),
  token_endpoint_auth_method: Schema.optionalKey(Schema.String),
});
export type AuthMcpClientRegistration = typeof AuthMcpClientRegistration.Type;

export const AuthMcpRegisteredClient = Schema.Struct({
  client_id: Schema.String,
  client_name: Schema.String,
  redirect_uris: Schema.Array(Schema.String),
  grant_types: Schema.Array(Schema.Literal("authorization_code")),
  response_types: Schema.Array(Schema.Literal("code")),
  token_endpoint_auth_method: Schema.Literal("none"),
}).pipe(HttpApiSchema.status(201));
export type AuthMcpRegisteredClient = typeof AuthMcpRegisteredClient.Type;

export class AuthMcpRegistrationError extends Schema.Error<AuthMcpRegistrationError>(
  "AuthMcpRegistrationError",
)(
  {
    error: Schema.Literals(["invalid_client_metadata", "invalid_redirect_uri"]),
    error_description: Schema.String,
  },
  { httpApiStatus: 400 },
) {
  override get message(): string {
    return this.error_description;
  }
}

/** Fields are optional here because the server validates them. */
export const AuthMcpAuthorizationRequest = Schema.Struct({
  response_type: Schema.optionalKey(Schema.String),
  client_id: Schema.optionalKey(Schema.String),
  redirect_uri: Schema.optionalKey(Schema.String),
  code_challenge: Schema.optionalKey(Schema.String),
  code_challenge_method: Schema.optionalKey(Schema.String),
  state: Schema.optionalKey(Schema.RedactedFromValue(Schema.String)),
  resource: Schema.optionalKey(Schema.String),
});
export type AuthMcpAuthorizationRequest = typeof AuthMcpAuthorizationRequest.Type;

/** Server-validated request details, trusted by the client only for display. */
export const AuthMcpApprovalDetails = Schema.Struct({
  /** Self-declared by the client, so shown as such. */
  clientName: Schema.String,
  redirectHost: Schema.String,
  environmentHost: Schema.String,
  csrfToken: Schema.optionalKey(Schema.String),
  /** Only scopes held by this session qualify; others need a pairing code. Absent with `csrfToken`. */
  oneClickAccess: Schema.optionalKey(Schema.Array(AuthMcpClientAccess)),
  /** A managed policy's runtime-mode ceiling; the page loads without the server's config. */
  runtimeModeCeiling: Schema.optionalKey(
    Schema.Struct({ organization: Schema.String, maxRuntimeMode: RuntimeMode }),
  ),
});
export type AuthMcpApprovalDetails = typeof AuthMcpApprovalDetails.Type;

export const AuthMcpApprovalRedirect = Schema.Struct({
  redirectTo: Schema.String,
});
export type AuthMcpApprovalRedirect = typeof AuthMcpApprovalRedirect.Type;

export const AuthMcpApprovalDecision = Schema.Union([
  Schema.TaggedStruct("deny", {}),
  Schema.TaggedStruct("pairing-code", {
    access: AuthMcpClientAccess,
    code: TrimmedNonEmptyString,
  }),
  Schema.TaggedStruct("browser-session", {
    access: AuthMcpClientAccess,
    csrfToken: Schema.String,
  }),
]);
export type AuthMcpApprovalDecision = typeof AuthMcpApprovalDecision.Type;

export const AuthMcpApprovalDecisionRequest = Schema.Struct({
  authorization: AuthMcpAuthorizationRequest,
  decision: AuthMcpApprovalDecision,
});
export type AuthMcpApprovalDecisionRequest = typeof AuthMcpApprovalDecisionRequest.Type;

export class AuthMcpApprovalError extends Schema.TaggedError<AuthMcpApprovalError>()(
  "AuthMcpApprovalError",
  { message: Schema.String },
  { httpApiStatus: 400 },
) {}

export const AuthMcpTokenRequest = Schema.Struct({
  grant_type: Schema.optionalKey(Schema.String),
  code: Schema.optionalKey(Schema.RedactedFromValue(Schema.String)),
  redirect_uri: Schema.optionalKey(Schema.String),
  client_id: Schema.optionalKey(Schema.String),
  code_verifier: Schema.optionalKey(Schema.RedactedFromValue(Schema.String)),
  resource: Schema.optionalKey(Schema.String),
}).pipe(HttpApiSchema.asFormUrlEncoded());
export type AuthMcpTokenRequest = typeof AuthMcpTokenRequest.Type;

/**
 * RFC 7009 token revocation: whoever holds an agent's access token may end its session. A link
 * that signs in again uses it to end the session its old token held.
 */
export const AuthMcpRevokeRequest = Schema.Struct({
  token: Schema.RedactedFromValue(Schema.String),
  token_type_hint: Schema.optionalKey(Schema.String),
}).pipe(HttpApiSchema.asFormUrlEncoded());
export type AuthMcpRevokeRequest = typeof AuthMcpRevokeRequest.Type;

export const AuthMcpTokenResult = Schema.Struct({
  access_token: Schema.String,
  token_type: Schema.Literal("Bearer"),
  expires_in: Schema.Number,
  scope: Schema.String,
});
export type AuthMcpTokenResult = typeof AuthMcpTokenResult.Type;

export class AuthMcpTokenError extends Schema.Error<AuthMcpTokenError>("AuthMcpTokenError")(
  {
    error: Schema.Literals([
      "invalid_request",
      "invalid_client",
      "invalid_grant",
      "unsupported_grant_type",
    ]),
    error_description: Schema.String,
  },
  { httpApiStatus: 400 },
) {
  override get message(): string {
    return this.error_description;
  }
}
