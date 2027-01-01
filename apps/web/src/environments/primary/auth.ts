import type {
  AuthBrowserSessionResult,
  AuthClientMetadata,
  AuthEnvironmentScope,
  ServerAuthSessionMethod,
  AuthSessionId,
  AuthSessionState,
} from "@weave/contracts";
import { EnvironmentHttpCommonError, PRIMARY_LOCAL_ENVIRONMENT_ID } from "@weave/contracts";
import type { EnvironmentHttpCommonError as EnvironmentHttpCommonErrorType } from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { HttpClientError } from "effect/http";

import {
  getPairingTokenFromUrl,
  PAIRING_CODE_REJECTED_MESSAGE,
  stripPairingTokenFromUrl as stripPairingTokenUrl,
} from "@weave/shared/remote";

import { isDesktopCredentialRejected, readDesktopPrimaryBearerToken } from "./desktopAuth";
import { PrimaryEnvironmentHttpClient } from "./httpClient";
import { runPrimaryHttp } from "../../lib/runtime";

const PrimaryEnvironmentRequestOperation = Schema.Literals([
  "fetch-session-state",
  "exchange-bootstrap-credential",
  "fetch-environment-descriptor",
  "create-pairing-credential",
  "list-pairing-links",
  "revoke-pairing-link",
  "list-client-sessions",
  "revoke-client-session",
  "revoke-other-client-sessions",
]);
type PrimaryEnvironmentRequestOperation = typeof PrimaryEnvironmentRequestOperation.Type;

export class PrimaryEnvironmentRequestError extends Schema.TaggedError<PrimaryEnvironmentRequestError>()(
  "PrimaryEnvironmentRequestError",
  {
    operation: PrimaryEnvironmentRequestOperation,
    status: Schema.Number,
    pairingLinkId: Schema.optional(Schema.String),
    sessionId: Schema.optional(Schema.String),
    cause: Schema.Defect(),
  },
) {
  static fromCause(input: {
    readonly operation: PrimaryEnvironmentRequestOperation;
    readonly cause: unknown;
    readonly pairingLinkId?: string;
    readonly sessionId?: string;
  }): PrimaryEnvironmentRequestError {
    const status = readHttpApiStatus(input.cause) ?? 500;
    return new PrimaryEnvironmentRequestError({
      operation: input.operation,
      status,
      ...(input.pairingLinkId !== undefined ? { pairingLinkId: input.pairingLinkId } : {}),
      ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}),
      cause: input.cause,
    });
  }

  override get message(): string {
    return `Primary environment request failed during ${this.operation} (HTTP ${this.status}).`;
  }
}

const isPrimaryEnvironmentRequestError = Schema.is(PrimaryEnvironmentRequestError);

export class PrimaryEnvironmentPairingCredentialRejectedError extends Schema.TaggedError<PrimaryEnvironmentPairingCredentialRejectedError>()(
  "PrimaryEnvironmentPairingCredentialRejectedError",
  {
    providedLength: Schema.Number,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return PAIRING_CODE_REJECTED_MESSAGE;
  }
}

export const isPairingCredentialRejected = Schema.is(
  PrimaryEnvironmentPairingCredentialRejectedError,
);

export class PrimaryEnvironmentAuthSessionTimeoutError extends Schema.TaggedError<PrimaryEnvironmentAuthSessionTimeoutError>()(
  "PrimaryEnvironmentAuthSessionTimeoutError",
  {
    timeoutMs: Schema.Number,
    elapsedMs: Schema.Number,
  },
) {
  override get message(): string {
    return "Timed out waiting for authenticated session after bootstrap.";
  }
}

/** No answer so far, when the user asks for the error in the middle of a question. */
export class SignInUnansweredError extends Schema.TaggedError<SignInUnansweredError>()(
  "SignInUnansweredError",
  {},
) {
  override get message(): string {
    return "The server isn't answering.";
  }
}

const isSignInUnanswered = Schema.is(SignInUnansweredError);

const isAuthSessionTimeout = Schema.is(PrimaryEnvironmentAuthSessionTimeoutError);

export class PrimaryEnvironmentPairingCredentialRequiredError extends Schema.TaggedError<PrimaryEnvironmentPairingCredentialRequiredError>()(
  "PrimaryEnvironmentPairingCredentialRequiredError",
  {
    providedLength: Schema.Number,
  },
) {
  override get message(): string {
    return "Paste a pairing link or its code to continue.";
  }
}

const isEnvironmentHttpCommonError = Schema.is(EnvironmentHttpCommonError);

export interface ServerPairingLinkRecord {
  readonly id: string;
  readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
  readonly subject: string;
  readonly label?: string;
  readonly createdAt: string;
  readonly expiresAt: string;
}

export interface ServerClientSessionRecord {
  readonly sessionId: AuthSessionId;
  readonly subject: string;
  readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
  readonly method: ServerAuthSessionMethod;
  readonly client: AuthClientMetadata;
  readonly issuedAt: string;
  readonly expiresAt: string;
  readonly lastConnectedAt: string | null;
  readonly connected: boolean;
  readonly current: boolean;
}

type ServerAuthGateState =
  | { status: "authenticated" }
  | {
      status: "requires-auth";
      /** Null when the server held off the session probe, so its pairing methods are unknown. */
      auth: AuthSessionState["auth"] | null;
      errorMessage?: string;
      /** The server said no. Without it the sign-in only failed, as while a server restarts. */
      refused?: true;
    };

let bootstrapPromise: Promise<ServerAuthGateState> | null = null;
let resolvedAuthenticatedGateState: ServerAuthGateState | null = null;
let explicitPairingRequested = false;
const AUTH_SESSION_ESTABLISH_TIMEOUT_MS = 2_000;
const AUTH_SESSION_ESTABLISH_STEP_MS = 100;

export function peekPairingTokenFromUrl(): string | null {
  return getPairingTokenFromUrl(new URL(window.location.href));
}

export function stripPairingTokenFromUrl() {
  const url = new URL(window.location.href);
  const next = stripPairingTokenUrl(url);
  if (next.toString() === url.toString()) {
    return;
  }
  window.history.replaceState(window.history.state, document.title, next.toString());
}

function getDesktopBootstrapCredential(): string | null {
  // DesktopBackendConfiguration gives primary and WSL the same bootstrap token.
  const bootstraps = window.desktopBridge?.getLocalEnvironmentBootstraps() ?? [];
  const primary = bootstraps.find((entry) => entry.id === PRIMARY_LOCAL_ENVIRONMENT_ID);
  return typeof primary?.bootstrapToken === "string" && primary.bootstrapToken.length > 0
    ? primary.bootstrapToken
    : null;
}

/** The name of the computer behind this page's server, or null when it cannot be read. */
export async function fetchPrimaryEnvironmentLabel(): Promise<string | null> {
  try {
    const descriptor = await runPrimaryHttp(
      PrimaryEnvironmentHttpClient.pipe(Effect.flatMap((client) => client.metadata.descriptor())),
    );
    return descriptor.label;
  } catch {
    return null;
  }
}

/** A busy computer needed 23 seconds for its first answer. */
export const SIGN_IN_ANSWER_TIMEOUT_MS = 30_000;

/**
 * A question of the sign-in. Without an answer it fails, so that the next try can ask anew. The
 * desktop app has its token only once its server is up, and that wait has no limit here.
 */
async function askWithinLimit<A, E>(
  question: Effect.Effect<A, E, PrimaryEnvironmentHttpClient>,
): Promise<A> {
  await readDesktopPrimaryBearerToken();
  return runPrimaryHttp(question.pipe(Effect.timeout(SIGN_IN_ANSWER_TIMEOUT_MS)));
}

export async function fetchSessionState(): Promise<AuthSessionState> {
  return retryTransientBootstrap(async () => {
    try {
      return await askWithinLimit(
        PrimaryEnvironmentHttpClient.pipe(
          Effect.flatMap((client) => client.auth.session({ headers: {} })),
        ),
      );
    } catch (error) {
      throw PrimaryEnvironmentRequestError.fromCause({
        operation: "fetch-session-state",
        cause: error,
      });
    }
  });
}

function readHttpApiStatus(error: unknown): number | null {
  if (isDesktopCredentialRejected(error)) return 401;
  if (isEnvironmentHttpCommonError(error)) {
    return readEnvironmentHttpErrorStatus(error);
  }
  return HttpClientError.isHttpClientError(error) && error.response !== undefined
    ? error.response.status
    : null;
}

function readEnvironmentHttpErrorStatus(error: EnvironmentHttpCommonErrorType): number {
  switch (error._tag) {
    case "EnvironmentRequestInvalidError":
      return 400;
    case "EnvironmentAuthInvalidError":
      return 401;
    case "EnvironmentTooManyAttemptsError":
      return 429;
    case "EnvironmentScopeRequiredError":
    case "EnvironmentOperationForbiddenError":
      return 403;
    case "EnvironmentResourceNotFoundError":
      return 404;
    case "EnvironmentClientOutOfDateError":
      return 426;
    case "EnvironmentInternalError":
      return 500;
  }
}

async function exchangeBootstrapCredential(
  credential: string,
  ask: typeof askWithinLimit = askWithinLimit,
): Promise<AuthBrowserSessionResult> {
  return retryTransientBootstrap(async () => {
    try {
      return await ask(
        PrimaryEnvironmentHttpClient.pipe(
          Effect.flatMap((client) => client.auth.browserSession({ payload: { credential } })),
        ),
      );
    } catch (error) {
      // Its message tells the user how long to wait.
      if (isEnvironmentHttpCommonError(error) && error._tag === "EnvironmentTooManyAttemptsError") {
        throw error;
      }
      if (
        isEnvironmentHttpCommonError(error) &&
        error._tag === "EnvironmentAuthInvalidError" &&
        error.reason === "invalid_credential"
      ) {
        throw new PrimaryEnvironmentPairingCredentialRejectedError({
          providedLength: credential.length,
          cause: error,
        });
      }
      throw PrimaryEnvironmentRequestError.fromCause({
        operation: "exchange-bootstrap-credential",
        cause: error,
      });
    }
  });
}

async function waitForAuthenticatedSessionAfterBootstrap(): Promise<AuthSessionState> {
  const startedAt = Date.now();

  while (true) {
    const session = await fetchSessionState();
    if (session.authenticated) {
      return session;
    }

    const elapsedMs = Date.now() - startedAt;
    if (elapsedMs >= AUTH_SESSION_ESTABLISH_TIMEOUT_MS) {
      throw new PrimaryEnvironmentAuthSessionTimeoutError({
        timeoutMs: AUTH_SESSION_ESTABLISH_TIMEOUT_MS,
        elapsedMs,
      });
    }

    await waitForBootstrapRetry(AUTH_SESSION_ESTABLISH_STEP_MS);
  }
}

const TRANSIENT_BOOTSTRAP_STATUS_CODES = new Set([502, 503, 504]);
const BOOTSTRAP_RETRY_TIMEOUT_MS = 15_000;
const BOOTSTRAP_RETRY_STEP_MS = 500;

async function retryTransientBootstrap<T>(operation: () => Promise<T>): Promise<T> {
  const startedAt = Date.now();
  while (true) {
    try {
      return await operation();
    } catch (error) {
      if (!isTransientBootstrapError(error)) {
        throw error;
      }

      if (Date.now() - startedAt >= BOOTSTRAP_RETRY_TIMEOUT_MS) {
        throw error;
      }

      await waitForBootstrapRetry(BOOTSTRAP_RETRY_STEP_MS);
    }
  }
}

function waitForBootstrapRetry(delayMs: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, delayMs);
  });
}

export function isTransientBootstrapError(error: unknown): boolean {
  if (isPrimaryEnvironmentRequestError(error)) {
    return (
      TRANSIENT_BOOTSTRAP_STATUS_CODES.has(error.status) ||
      isTransportError(error.cause) ||
      (HttpClientError.isHttpClientError(error.cause) && error.cause.response === undefined) ||
      error.cause instanceof TypeError
    );
  }

  if (error instanceof TypeError) {
    return true;
  }

  return error instanceof DOMException && error.name === "AbortError";
}

function isTransportError(error: unknown): boolean {
  return HttpClientError.isHttpClientError(error) && error.reason._tag === "TransportError";
}

/**
 * The session probe, or signed out when the server is holding off rejected remote credentials.
 * A valid pairing credential still passes then, so the browser must go on to pair.
 */
async function probeSessionBeforePairing(): Promise<
  AuthSessionState | { readonly authenticated: false; readonly auth: null }
> {
  try {
    return await fetchSessionState();
  } catch (error) {
    if (
      isPrimaryEnvironmentRequestError(error) &&
      isEnvironmentHttpCommonError(error.cause) &&
      error.cause._tag === "EnvironmentTooManyAttemptsError"
    ) {
      return { authenticated: false, auth: null };
    }
    throw error;
  }
}

/** A refusal stays one until someone acts. Any other failure can pass, as when a server restarts. */
export const canSignInRecover = (error: unknown): boolean =>
  isSignInUnanswered(error) || (isPrimaryEnvironmentRequestError(error) && !isRefusal(error));

/** Whether the server said no. Anything else only failed, as while a server restarts. */
export const isRefusal = (error: unknown): boolean =>
  isPairingCredentialRejected(error) ||
  // Thrown only after the server answered "not authenticated" once more; without an answer the
  // request itself fails.
  isAuthSessionTimeout(error) ||
  (isPrimaryEnvironmentRequestError(error) && (error.status === 401 || error.status === 403));

async function bootstrapServerAuth(): Promise<ServerAuthGateState> {
  const currentSession = await probeSessionBeforePairing();
  if (currentSession.authenticated) {
    return { status: "authenticated" };
  }

  const bootstrapCredential = getDesktopBootstrapCredential();
  if (!bootstrapCredential) {
    return {
      status: "requires-auth",
      auth: currentSession.auth,
      ...(currentSession.auth === null ? {} : { refused: true }),
    };
  }

  try {
    await exchangeBootstrapCredential(bootstrapCredential);
    await waitForAuthenticatedSessionAfterBootstrap();
    return { status: "authenticated" };
  } catch (error) {
    return {
      status: "requires-auth",
      auth: currentSession.auth,
      errorMessage: error instanceof Error ? error.message : "Authentication failed.",
      ...(isRefusal(error) ? { refused: true } : {}),
    };
  }
}

export async function submitServerAuthCredential(credential: string): Promise<void> {
  const trimmedCredential = credential.trim();
  if (!trimmedCredential) {
    throw new PrimaryEnvironmentPairingCredentialRequiredError({
      providedLength: credential.length,
    });
  }

  resolvedAuthenticatedGateState = null;
  // A code works once, so an answer that comes late must still count.
  await exchangeBootstrapCredential(trimmedCredential, runPrimaryHttp);
  await waitForAuthenticatedSessionAfterBootstrap();
  resolvedAuthenticatedGateState = { status: "authenticated" };
  bootstrapPromise = null;
  explicitPairingRequested = false;
  stripPairingTokenFromUrl();
}

/** Never spends a code from the URL; the pairing page does that once the person confirms. */
export async function resolveInitialServerAuthGateState(
  // The router's location: during a redirect the address bar still holds the previous one.
  location: URL = new URL(window.location.href),
): Promise<ServerAuthGateState> {
  // Preserve explicit grant replacement across the auth-gate reload triggered by token removal.
  if (location.pathname.replace(/\/+$/, "") !== "/pair") {
    explicitPairingRequested = false;
  } else if (getPairingTokenFromUrl(location)) {
    explicitPairingRequested = true;
  }
  if (explicitPairingRequested) {
    const currentSession = await probeSessionBeforePairing();
    return { status: "requires-auth", auth: currentSession.auth };
  }

  if (bootstrapPromise) {
    return bootstrapPromise;
  }
  if (resolvedAuthenticatedGateState?.status === "authenticated") {
    return resolvedAuthenticatedGateState;
  }

  const nextPromise = bootstrapServerAuth();
  bootstrapPromise = nextPromise;
  return nextPromise
    .then((result) => {
      if (bootstrapPromise === nextPromise && result.status === "authenticated") {
        resolvedAuthenticatedGateState = result;
      }
      return result;
    })
    .finally(() => {
      if (bootstrapPromise === nextPromise) {
        bootstrapPromise = null;
      }
    });
}

export function __resetServerAuthBootstrapForTests() {
  bootstrapPromise = null;
  resolvedAuthenticatedGateState = null;
  explicitPairingRequested = false;
}
