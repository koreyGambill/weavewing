import {
  authScopeRequiredResponse,
  AuthAccessWriteScope,
  AuthChannelsPostScope,
  AuthOrchestrationOperateScope,
  CLIENT_CAPABILITIES_QUERY_PARAM,
  CLIENT_WIRE_REVISION_QUERY_PARAM,
  MINIMUM_CLIENT_WIRE_REVISION,
  AuthStandardClientScopes,
  EnvironmentClientOutOfDateError,
  AuthGrantScope,
  EnvironmentAuthInvalidError,
  type EnvironmentAuthInvalidReason,
  EnvironmentHttpApi,
  EnvironmentHttpForbiddenError,
  EnvironmentInternalError,
  type EnvironmentInternalErrorReason,
  EnvironmentOperationForbiddenError,
  EnvironmentRequestInvalidError,
  type EnvironmentRequestInvalidReason,
  EnvironmentResourceNotFoundError,
  type EnvironmentResourceNotFoundReason,
  EnvironmentScopeRequiredError,
  EnvironmentTooManyAttemptsError,
  EnvironmentAuthenticatedAuth,
  EnvironmentAuthenticatedPrincipal,
  mcpClientScopes,
} from "@weave/contracts";
import type { AuthEnvironmentScope, AuthSessionId, DpopFailureReason } from "@weave/contracts";
import { parseOAuthScope } from "@weave/shared/oauthScope";
import { causeErrorTag } from "@weave/shared/observability";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Layer from "effect/Layer";
import * as Cookies from "effect/http/Cookies";
import * as HttpEffect from "effect/http/HttpEffect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import * as EnvironmentAuth from "./EnvironmentAuth.ts";
import * as ServerProofs from "./ServerProofs.ts";
import * as SessionStore from "./SessionStore.ts";
import { deriveAuthClientMetadata } from "./utils.ts";
import { checkRequestDpopProof } from "./dpop.ts";
import { rejectedCredentialOutcome } from "./connectionAttempts.ts";
import * as ConnectionAttemptLog from "./ConnectionAttemptLog.ts";
import * as AuthAttemptBackoff from "./AuthAttemptBackoff.ts";
import { requestUrl } from "../requestUrl.ts";
import { clientAuthInvalidReason, readClientWireCapabilities } from "../clientWireCompat.ts";

const isEnvironmentScopeRequiredError = Schema.is(EnvironmentScopeRequiredError);

const CREDENTIAL_RESPONSE_HEADERS = {
  "cache-control": "no-store",
  pragma: "no-cache",
} as const;

const appendCredentialResponseHeaders = HttpEffect.appendPreResponseHandler((_request, response) =>
  Effect.succeed(HttpServerResponse.setHeaders(response, CREDENTIAL_RESPONSE_HEADERS)),
);

const appendDpopChallengeHeader = HttpEffect.appendPreResponseHandler((_request, response) =>
  Effect.succeed(HttpServerResponse.setHeader(response, "www-authenticate", "DPoP")),
);

const appendDpopChallengeOnUnauthorized =
  /* Request instrumentation already owns the span; keep this helper in that context. */
  Effect.fnUntraced(function* (error: EnvironmentAuthInvalidError) {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const usesDpop =
      (request.originalUrl.startsWith("/oauth/token") && request.headers.dpop !== undefined) ||
      /^DPoP /i.test(request.headers.authorization ?? "");
    if (usesDpop) {
      yield* appendDpopChallengeHeader;
    }
    return yield* error;
  });

const currentEnvironmentTraceId = Effect.currentParentSpan.pipe(
  Effect.map((span) => span.traceId),
  Effect.orElseSucceed(() => "unavailable"),
);

export const annotateEnvironmentRequest =
  /* Request instrumentation already owns the span; keep this helper in that context. */
  Effect.fnUntraced(function* (endpoint: string) {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const url = requestUrl(request);
    const traceId = yield* currentEnvironmentTraceId;

    yield* Effect.addFinalizer((exit) =>
      exit._tag === "Failure"
        ? Effect.logWarning("environment api request failed", {
            endpoint,
            traceId,
            errorTag: causeErrorTag(exit.cause),
            cause: exit.cause,
          })
        : Effect.void,
    );
    yield* Effect.annotateLogsScoped({ "environment.endpoint": endpoint, traceId });
    yield* Effect.annotateCurrentSpan({
      "environment.endpoint": endpoint,
      "http.request.method": request.method,
      "url.path": url._tag === "Some" ? url.value.pathname : "unknown",
    });
  });

/** The capabilities the requesting client declared in its URL; none outside a request. */
const currentClientWireCapabilities = Effect.serviceOption(
  HttpServerRequest.HttpServerRequest,
).pipe(
  Effect.map((request) =>
    readClientWireCapabilities(
      Option.getOrNull(
        Option.flatMap(request, requestUrl).pipe(
          Option.map((url) => url.searchParams.get(CLIENT_CAPABILITIES_QUERY_PARAM)),
        ),
      ),
    ),
  ),
);

export function failEnvironmentAuthInvalid(
  reason: EnvironmentAuthInvalidReason,
  dpopFailureReason?: DpopFailureReason,
) {
  return Effect.all([currentEnvironmentTraceId, currentClientWireCapabilities]).pipe(
    Effect.flatMap(([traceId, client]) =>
      Effect.fail(
        new EnvironmentAuthInvalidError({
          code: "auth_invalid",
          reason: clientAuthInvalidReason(reason, client),
          ...(dpopFailureReason === undefined ? {} : { dpopFailureReason }),
          traceId,
        }),
      ),
    ),
  );
}

/**
 * Fails when the requesting client's `clientWireRevision` is below `minimum`. A client that declares
 * none predates `EnvironmentClientOutOfDateError`, so it gets `invalid_credential`, which it treats
 * as a stop rather than a retry; while `minimum` is 0 such clients pass.
 */
export const refuseOutdatedClient =
  /* Request instrumentation already owns the span; keep this helper in that context. */
  Effect.fnUntraced(function* (minimum: number) {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const declared = Option.getOrNull(
      Option.map(requestUrl(request), (url) =>
        url.searchParams.get(CLIENT_WIRE_REVISION_QUERY_PARAM),
      ),
    );
    const revision = declared !== null && /^\d{1,8}$/.test(declared) ? Number(declared) : 0;
    if (revision >= minimum) return;
    if (declared === null) return yield* failEnvironmentAuthInvalid("invalid_credential");
    return yield* new EnvironmentClientOutOfDateError({
      code: "client_out_of_date",
      minimumClientWireRevision: minimum,
      traceId: yield* currentEnvironmentTraceId,
    });
  });

/**
 * Lifts the pre-sign-in body cap once a request has authenticated. Routes with their own budget,
 * such as speech, webhooks and multipart uploads, still set it inside.
 */
export const withAuthenticatedBodyLimit = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.provideService(effect, HttpServerRequest.MaxBodySize, undefined);

/** Answers 429 with `Retry-After` for an address the sign-in backoff is holding off. */
export function failEnvironmentTooManyAttempts(error: { readonly retryAfterSeconds: number }) {
  const retryAfter = String(error.retryAfterSeconds);
  return Effect.all([
    currentEnvironmentTraceId,
    HttpEffect.appendPreResponseHandler((_request, response) =>
      Effect.succeed(HttpServerResponse.setHeader(response, "retry-after", retryAfter)),
    ),
  ]).pipe(
    Effect.flatMap(([traceId]) =>
      Effect.fail(
        new EnvironmentTooManyAttemptsError({
          code: "too_many_attempts",
          retryAfterSeconds: error.retryAfterSeconds,
          traceId,
        }),
      ),
    ),
  );
}

export function failEnvironmentInvalidRequest(reason: EnvironmentRequestInvalidReason) {
  return currentEnvironmentTraceId.pipe(
    Effect.flatMap((traceId) =>
      Effect.fail(new EnvironmentRequestInvalidError({ code: "invalid_request", reason, traceId })),
    ),
  );
}

export function failEnvironmentScopeRequired(requiredScope: AuthEnvironmentScope) {
  return currentEnvironmentTraceId.pipe(
    Effect.flatMap((traceId) =>
      Effect.fail(
        new EnvironmentScopeRequiredError({
          code: "insufficient_scope",
          ...authScopeRequiredResponse(requiredScope),
          traceId,
        }),
      ),
    ),
  );
}

/** Records a request refused for a missing permission, naming the session that lacked it. */
export const recordScopeRefusal = Effect.fn("ConnectionAttemptLog.recordScopeRefusal")(function* (
  requiredPermission: string,
  sessionId: AuthSessionId,
) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const attemptLog = yield* ConnectionAttemptLog.ConnectionAttemptLog;
  yield* attemptLog.record(request, {
    outcome: "insufficient_scope",
    status: 403,
    detail: requiredPermission,
    sessionId,
  });
});

// Records an exchange or sign-in refused before any session exists, and counts a rejected
// credential toward the address's backoff; never reads the credential.
const recordRejectedExchange =
  (
    attemptLog: ConnectionAttemptLog.ConnectionAttemptLog["Service"],
    backoff: AuthAttemptBackoff.AuthAttemptBackoff["Service"],
  ) =>
  (error: unknown) =>
    EnvironmentAuth.isServerAuthCredentialError(error) ||
    EnvironmentAuth.isServerAuthInvalidRequestError(error) ||
    EnvironmentAuth.isServerAuthInternalError(error)
      ? HttpServerRequest.HttpServerRequest.pipe(
          Effect.flatMap((request) =>
            attemptLog
              .record(request, rejectedCredentialOutcome(error))
              .pipe(
                Effect.andThen(
                  error._tag === "ServerAuthInvalidCredentialError"
                    ? backoff.recordFailure(request)
                    : Effect.void,
                ),
              ),
          ),
        )
      : Effect.void;

function failEnvironmentOperationForbidden(reason: "current_session_revoke_not_allowed") {
  return currentEnvironmentTraceId.pipe(
    Effect.flatMap((traceId) =>
      Effect.fail(
        new EnvironmentOperationForbiddenError({
          code: "operation_forbidden",
          reason,
          traceId,
        }),
      ),
    ),
  );
}

export function failEnvironmentNotFound(reason: EnvironmentResourceNotFoundReason) {
  return currentEnvironmentTraceId.pipe(
    Effect.flatMap((traceId) =>
      Effect.fail(new EnvironmentResourceNotFoundError({ code: "not_found", reason, traceId })),
    ),
  );
}

/**
 * `<img>` and WebSocket cannot set headers, so media routes (device hub, preview stream)
 * authenticate the way the `/ws` upgrade does: a cookie for browser sessions, or a short-lived
 * `wsTicket` minted over authenticated HTTP for bearer and DPoP clients.
 */
export const authenticateMediaRequest =
  /* Request instrumentation already owns the span; keep this helper in that context. */
  Effect.fnUntraced(function* (requiredScope: AuthEnvironmentScope) {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
    const session = yield* serverAuth.authenticateWebSocketUpgrade(request, "media").pipe(
      Effect.catch((error) =>
        Effect.gen(function* () {
          if (EnvironmentAuth.isServerAuthCredentialError(error)) {
            return yield* failEnvironmentAuthInvalid(
              EnvironmentAuth.serverAuthCredentialReason(error),
              EnvironmentAuth.serverAuthDpopFailureReason(error),
            );
          }
          if (error._tag === "AuthAttemptBackoffError") {
            return yield* failEnvironmentTooManyAttempts(error);
          }
          return yield* failEnvironmentInternal("internal_error", error);
        }),
      ),
    );
    if (!session.scopes.includes(requiredScope)) {
      yield* recordScopeRefusal(requiredScope, session.sessionId);
      return yield* failEnvironmentScopeRequired(requiredScope);
    }
    return session;
  });

export const failEnvironmentInternal =
  /* Request instrumentation already owns the span; keep this helper in that context. */
  Effect.fnUntraced(function* (reason: EnvironmentInternalErrorReason, error?: unknown) {
    const traceId = yield* currentEnvironmentTraceId;
    if (error !== undefined) {
      yield* Effect.logError("environment api operation failed", {
        reason,
        traceId,
        cause: error,
      });
    }
    return yield* new EnvironmentInternalError({ code: "internal_error", reason, traceId });
  });

// Plaintext LAN servers still need the cookie; TLS arrives through a proxy that sets X-Forwarded-Proto.
const sessionCookieOptions = (request: HttpServerRequest.HttpServerRequest) => ({
  httpOnly: true,
  path: "/",
  sameSite: "lax" as const,
  secure: Option.exists(requestUrl(request), (url) => url.protocol === "https:"),
});

const appendSessionCookie = (
  request: HttpServerRequest.HttpServerRequest,
  cookieName: string,
  token: string,
  expiresAt: DateTime.DateTime,
) =>
  Effect.fromResult(
    Cookies.set(Cookies.empty, cookieName, token, {
      ...sessionCookieOptions(request),
      expires: DateTime.toDate(expiresAt),
    }),
  ).pipe(
    Effect.catch(() => failEnvironmentInternal("browser_session_cookie_failed")),
    Effect.flatMap((cookies) =>
      HttpEffect.appendPreResponseHandler((_request, response) =>
        Effect.succeed(HttpServerResponse.mergeCookies(response, cookies)),
      ),
    ),
  );

export const requireEnvironmentScope = Effect.fn("environment.auth.requireScope")(function* (
  scope: AuthEnvironmentScope,
) {
  const session = yield* EnvironmentAuthenticatedPrincipal;
  if (!session.scopes.has(scope)) {
    return yield* failEnvironmentScopeRequired(scope);
  }
  return session;
});

/**
 * What the three-minute token opens: reading threads and projects, and speech to text. Nothing here
 * may write, run a prompt or command, or reach past this server for something the caller names, now
 * or later: a project change sets scripts, polishing a dictation runs the caller's instructions, and
 * a diff can come from any repository the host account sees. Those need a proof of their own.
 */
const WEB_ACCESS_ENDPOINTS: ReadonlySet<string> = new Set([
  "orchestration.shellSnapshot",
  "orchestration.threadSnapshot",
  "orchestration.threadTranscript",
  "orchestration.threadBoundedSnapshot",
  "orchestration.threadHistoryPage",
  "projects.snapshot",
  "voice.status",
  "voice.transcribe",
  "voice.transcribeCloud",
]);

export const layerAuthenticatedAuth = Layer.effect(
  EnvironmentAuthenticatedAuth,
  Effect.gen(function* () {
    const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
    const attemptLog = yield* ConnectionAttemptLog.ConnectionAttemptLog;
    return (httpEffect, { group, endpoint }) =>
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const webAccess = WEB_ACCESS_ENDPOINTS.has(`${group.identifier}.${endpoint.identifier}`);
        const session = yield* serverAuth.authenticateHttpRequest(request, { webAccess }).pipe(
          Effect.catchIf(EnvironmentAuth.isServerAuthCredentialError, (error) =>
            failEnvironmentAuthInvalid(
              EnvironmentAuth.serverAuthCredentialReason(error),
              EnvironmentAuth.serverAuthDpopFailureReason(error),
            ),
          ),
          Effect.catchTags({ AuthAttemptBackoffError: failEnvironmentTooManyAttempts }),
          Effect.catchIf(EnvironmentAuth.isServerAuthInternalError, (error) =>
            failEnvironmentInternal("internal_error", error),
          ),
        );
        return yield* httpEffect.pipe(
          withAuthenticatedBodyLimit,
          Effect.provideService(EnvironmentAuthenticatedPrincipal, {
            ...session,
            scopes: new Set(session.scopes),
          }),
          // Every authenticated API route passes here, so it is the one place to see its refusals.
          Effect.tapError((error) =>
            isEnvironmentScopeRequiredError(error)
              ? attemptLog.record(request, {
                  outcome: "insufficient_scope",
                  status: 403,
                  detail: error.requiredPermission ?? error.requiredScope,
                  sessionId: session.sessionId,
                })
              : Effect.void,
          ),
        );
      }).pipe(Effect.catchTags({ EnvironmentAuthInvalidError: appendDpopChallengeOnUnauthorized }));
  }),
);

export const layer = HttpApiBuilder.group(
  EnvironmentHttpApi,
  "auth",
  Effect.fnUntraced(function* (handlers) {
    const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
    const backoff = yield* AuthAttemptBackoff.AuthAttemptBackoff;
    const recordRejected = recordRejectedExchange(
      yield* ConnectionAttemptLog.ConnectionAttemptLog,
      backoff,
    );
    const sessions = yield* SessionStore.SessionStore;
    const serverProofs = yield* ServerProofs.ServerProofs;

    return handlers
      .handle(
        "session",
        Effect.fn("environment.auth.session")(
          function* (args) {
            yield* annotateEnvironmentRequest(args.endpoint.identifier);
            const request = yield* HttpServerRequest.HttpServerRequest;
            const result = yield* serverAuth.getSessionState(request);
            const credential = EnvironmentAuth.selectRequestCredential(
              request,
              sessions.cookieName,
              sessions.legacyCookieNames,
            );
            if (
              credential?.source === "legacy-cookie" &&
              result.authenticated &&
              result.sessionMethod === "browser-session-cookie" &&
              result.expiresAt
            ) {
              yield* appendSessionCookie(
                request,
                sessions.cookieName,
                credential.token,
                result.expiresAt,
              );
              yield* appendCredentialResponseHeaders;
            }
            return result;
          },
          Effect.catchTags({ AuthAttemptBackoffError: failEnvironmentTooManyAttempts }),
          Effect.catchIf(EnvironmentAuth.isServerAuthCredentialError, (error) =>
            failEnvironmentAuthInvalid(EnvironmentAuth.serverAuthCredentialReason(error)),
          ),
          Effect.catchIf(EnvironmentAuth.isServerAuthInternalError, (error) =>
            failEnvironmentInternal("internal_error", error),
          ),
        ),
      )
      .handle(
        "serverProof",
        // Unannotated: a failure would otherwise log a line for each question a stranger asks.
        Effect.fn("environment.auth.serverProof")(function* (args) {
          const request = yield* HttpServerRequest.HttpServerRequest;
          yield* appendCredentialResponseHeaders;
          return yield* serverProofs.answer(request, args.payload).pipe(
            Effect.catchTags({
              ServerProofRateLimitError: failEnvironmentTooManyAttempts,
              ServerProofRefusedError: () => failEnvironmentInvalidRequest("server_proof_refused"),
              ServerProofError: (error) => failEnvironmentInternal("internal_error", error),
            }),
          );
        }),
      )
      .handle(
        "serverProofToken",
        Effect.fn("environment.auth.serverProofToken")(
          function* (args) {
            yield* annotateEnvironmentRequest(args.endpoint.identifier);
            const request = yield* HttpServerRequest.HttpServerRequest;
            yield* refuseOutdatedClient(MINIMUM_CLIENT_WIRE_REVISION);
            yield* appendCredentialResponseHeaders;
            return yield* serverAuth.grantWebAccess(request, args.payload.proof);
          },
          Effect.catchTags({ AuthAttemptBackoffError: failEnvironmentTooManyAttempts }),
          Effect.catchIf(EnvironmentAuth.isServerAuthCredentialError, (error) =>
            failEnvironmentAuthInvalid(EnvironmentAuth.serverAuthCredentialReason(error)),
          ),
          Effect.catchIf(EnvironmentAuth.isServerAuthInternalError, (error) =>
            failEnvironmentInternal("access_token_issuance_failed", error),
          ),
        ),
      )
      .handle(
        "browserSession",
        Effect.fn("environment.auth.browserSession")(
          function* (args) {
            yield* annotateEnvironmentRequest(args.endpoint.identifier);
            const request = yield* HttpServerRequest.HttpServerRequest;
            yield* backoff.reserve(request);
            const previousCredential = EnvironmentAuth.selectRequestCredential(
              request,
              sessions.cookieName,
              sessions.legacyCookieNames,
            );
            const result = yield* serverAuth.createBrowserSession(
              args.payload.credential,
              deriveAuthClientMetadata({ request }),
              previousCredential &&
                EnvironmentAuth.isBrowserCookieCredential(previousCredential.source)
                ? previousCredential.token
                : undefined,
            );
            const cookieName = result.cookieName ?? sessions.cookieName;
            const selectedCookie = yield* Effect.fromResult(
              Cookies.set(Cookies.empty, cookieName, result.sessionToken, {
                ...sessionCookieOptions(request),
                expires: DateTime.toDate(result.response.expiresAt),
              }),
            ).pipe(Effect.catch(() => failEnvironmentInternal("browser_session_cookie_failed")));
            const sessionCookies = result.expireNormalCookie
              ? yield* Effect.fromResult(
                  Cookies.expireCookie(
                    selectedCookie,
                    sessions.cookieName,
                    sessionCookieOptions(request),
                  ),
                ).pipe(Effect.catch(() => failEnvironmentInternal("browser_session_cookie_failed")))
              : selectedCookie;

            yield* HttpEffect.appendPreResponseHandler((_request, response) =>
              Effect.succeed(HttpServerResponse.mergeCookies(response, sessionCookies)),
            );
            yield* appendCredentialResponseHeaders;
            yield* backoff.recordSuccess(request);
            return result.response;
          },
          Effect.tapError(recordRejected),
          Effect.catchTags({ AuthAttemptBackoffError: failEnvironmentTooManyAttempts }),
          Effect.catchIf(EnvironmentAuth.isServerAuthCredentialError, (error) =>
            failEnvironmentAuthInvalid(
              EnvironmentAuth.serverAuthCredentialReason(error),
              EnvironmentAuth.serverAuthDpopFailureReason(error),
            ),
          ),
          Effect.catchIf(EnvironmentAuth.isServerAuthInternalError, (error) =>
            failEnvironmentInternal("browser_session_issuance_failed", error),
          ),
        ),
      )
      .handle(
        "token",
        Effect.fn("environment.auth.token")(
          function* (args) {
            yield* annotateEnvironmentRequest(args.endpoint.identifier);
            const request = yield* HttpServerRequest.HttpServerRequest;
            yield* backoff.reserve(request);
            const requestedScopes =
              args.payload.scope === undefined
                ? undefined
                : (parseOAuthScope(args.payload.scope)?.filter(Schema.is(AuthGrantScope)) ?? null);
            if (requestedScopes === null || requestedScopes?.length === 0) {
              yield* recordRejected(new EnvironmentAuth.ServerAuthInvalidScopeError({}));
              return yield* failEnvironmentInvalidRequest("invalid_scope");
            }
            // Not recorded: a replayer also holds the subject token and could sign its own proof.
            // Recording would let anyone write replay state to disk.
            const proof = args.headers.dpop
              ? yield* checkRequestDpopProof({ request }).pipe(
                  Effect.tapError(recordRejected),
                  Effect.catchIf(EnvironmentAuth.isServerAuthCredentialError, (error) =>
                    appendDpopChallengeHeader.pipe(
                      Effect.andThen(
                        failEnvironmentAuthInvalid(
                          "invalid_credential",
                          EnvironmentAuth.serverAuthDpopFailureReason(error),
                        ),
                      ),
                    ),
                  ),
                  Effect.catchIf(EnvironmentAuth.isServerAuthInternalError, (error) =>
                    failEnvironmentInternal("access_token_issuance_failed", error),
                  ),
                )
              : undefined;
            yield* appendCredentialResponseHeaders;
            return yield* serverAuth
              .exchangeBootstrapCredentialForAccessToken(
                args.payload.subject_token,
                requestedScopes,
                deriveAuthClientMetadata({
                  request,
                  presented: {
                    ...(args.payload.client_label ? { label: args.payload.client_label } : {}),
                    ...(args.payload.client_device_type
                      ? { deviceType: args.payload.client_device_type }
                      : {}),
                    ...(args.payload.client_os ? { os: args.payload.client_os } : {}),
                  },
                }),
                proof ? { proofKeyThumbprint: proof.thumbprint } : undefined,
              )
              .pipe(
                Effect.tapError(recordRejected),
                Effect.tap(() => backoff.recordSuccess(request)),
              );
          },
          Effect.catchTags({ AuthAttemptBackoffError: failEnvironmentTooManyAttempts }),
          Effect.catchIf(EnvironmentAuth.isServerAuthCredentialError, (error) =>
            failEnvironmentAuthInvalid(
              EnvironmentAuth.serverAuthCredentialReason(error),
              EnvironmentAuth.serverAuthDpopFailureReason(error),
            ),
          ),
          Effect.catchIf(EnvironmentAuth.isServerAuthInvalidRequestError, (error) =>
            failEnvironmentInvalidRequest(EnvironmentAuth.serverAuthInvalidRequestReason(error)),
          ),
          Effect.catchIf(EnvironmentAuth.isServerAuthInternalError, (error) =>
            failEnvironmentInternal("access_token_issuance_failed", error),
          ),
        ),
      )
      .handle(
        "webSocketTicket",
        Effect.fn("environment.auth.webSocketTicket")(
          function* (args) {
            yield* annotateEnvironmentRequest(args.endpoint.identifier);
            const session = yield* EnvironmentAuthenticatedPrincipal;
            yield* refuseOutdatedClient(MINIMUM_CLIENT_WIRE_REVISION);
            yield* appendCredentialResponseHeaders;
            return yield* serverAuth.issueWebSocketTicket(session);
          },
          Effect.catchIf(EnvironmentAuth.isServerAuthInternalError, (error) =>
            failEnvironmentInternal("websocket_ticket_issuance_failed", error),
          ),
        ),
      )
      .handle(
        "webSocketTicketFor",
        Effect.fn("environment.auth.webSocketTicketFor")(
          function* (args) {
            yield* annotateEnvironmentRequest(args.endpoint.identifier);
            const session = yield* EnvironmentAuthenticatedPrincipal;
            // Only the connection's own ticket states a revision; media tickets ride on it.
            if (args.params.use === "rpc") {
              yield* refuseOutdatedClient(MINIMUM_CLIENT_WIRE_REVISION);
            }
            yield* appendCredentialResponseHeaders;
            return yield* serverAuth.issueWebSocketTicket(session, { use: args.params.use });
          },
          Effect.catchIf(EnvironmentAuth.isServerAuthInternalError, (error) =>
            failEnvironmentInternal("websocket_ticket_issuance_failed", error),
          ),
        ),
      )
      .handle(
        "pairingCredential",
        Effect.fn("environment.auth.pairingCredential")(
          function* (args) {
            yield* annotateEnvironmentRequest(args.endpoint.identifier);
            const session = yield* requireEnvironmentScope(AuthAccessWriteScope);
            const delegatedScopes =
              args.payload.feedChannels !== undefined
                ? mcpClientScopes("post-to-feeds")
                : args.payload.access
                  ? mcpClientScopes(args.payload.access)
                  : (args.payload.scopes ?? AuthStandardClientScopes);
            if (
              delegatedScopes.length === 0 ||
              new Set<AuthEnvironmentScope>(delegatedScopes).size !== delegatedScopes.length
            ) {
              return yield* failEnvironmentInvalidRequest("invalid_scope");
            }
            for (const delegatedScope of delegatedScopes) {
              // Posting to a feed is part of operating here, which no session holds on its own.
              const held =
                delegatedScope === AuthChannelsPostScope
                  ? AuthOrchestrationOperateScope
                  : delegatedScope;
              if (!session.scopes.has(held)) {
                return yield* failEnvironmentScopeRequired(held);
              }
            }
            return yield* serverAuth.issuePairingCredential(args.payload);
          },
          Effect.catchIf(EnvironmentAuth.isServerAuthInternalError, (error) =>
            failEnvironmentInternal("pairing_credential_issuance_failed", error),
          ),
          Effect.catchTags({
            ManagedPolicyRefusedError: (error) =>
              Effect.fail(new EnvironmentHttpForbiddenError({ message: error.message })),
          }),
        ),
      )
      .handle(
        "revokePairingLink",
        Effect.fn("environment.auth.revokePairingLink")(
          function* (args) {
            yield* annotateEnvironmentRequest(args.endpoint.identifier);
            yield* requireEnvironmentScope(AuthAccessWriteScope);
            const revoked = yield* serverAuth.revokePairingLink(args.payload.id);
            return { revoked };
          },
          Effect.catchIf(EnvironmentAuth.isServerAuthInternalError, (error) =>
            failEnvironmentInternal("pairing_link_revoke_failed", error),
          ),
        ),
      )
      .handle(
        "revokeClient",
        Effect.fn("environment.auth.revokeClient")(
          function* (args) {
            yield* annotateEnvironmentRequest(args.endpoint.identifier);
            const session = yield* requireEnvironmentScope(AuthAccessWriteScope);
            const revoked = yield* serverAuth.revokeClientSession(
              session.sessionId,
              args.payload.sessionId,
            );
            return { revoked, endsConnections: true as const };
          },
          Effect.catchTags({
            ServerAuthForbiddenOperationError: () =>
              failEnvironmentOperationForbidden("current_session_revoke_not_allowed"),
          }),
          Effect.catchIf(EnvironmentAuth.isServerAuthInternalError, (error) =>
            failEnvironmentInternal("client_session_revoke_failed", error),
          ),
        ),
      )
      .handle(
        "setClientFeedChannels",
        Effect.fn("environment.auth.setClientFeedChannels")(
          function* (args) {
            yield* annotateEnvironmentRequest(args.endpoint.identifier);
            yield* requireEnvironmentScope(AuthAccessWriteScope);
            const updated = yield* serverAuth.setClientFeedChannels(
              args.payload.sessionId,
              args.payload.feedChannels,
            );
            return { updated };
          },
          Effect.catchIf(EnvironmentAuth.isServerAuthInternalError, (error) =>
            failEnvironmentInternal("client_session_feeds_update_failed", error),
          ),
        ),
      )
      .handle(
        "revokeOtherClients",
        Effect.fn("environment.auth.revokeOtherClients")(
          function* (args) {
            yield* annotateEnvironmentRequest(args.endpoint.identifier);
            const session = yield* requireEnvironmentScope(AuthAccessWriteScope);
            const revokedCount = yield* serverAuth.revokeOtherClientSessions(session.sessionId);
            return { revokedCount };
          },
          Effect.catchIf(EnvironmentAuth.isServerAuthInternalError, (error) =>
            failEnvironmentInternal("client_session_revoke_failed", error),
          ),
        ),
      );
  }),
);
