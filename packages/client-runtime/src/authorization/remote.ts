import {
  AuthAccessTokenType,
  type AuthClientPresentationMetadata,
  AuthEnvironmentBootstrapTokenType,
  AuthTokenExchangeGrantType,
  CLIENT_CAPABILITIES_QUERY_PARAM,
  CLIENT_WIRE_REVISION,
  CLIENT_WIRE_REVISION_QUERY_PARAM,
  type ClientConnectionMethod,
  type AuthEnvironmentScope,
  type AuthWebSocketTicketResult,
  type AuthWebSocketTicketUse,
} from "@weave/contracts";
import { encodeOAuthScope } from "@weave/shared/oauthScope";
import { hashTelemetryId } from "@weave/shared/telemetryId";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { CLIENT_WIRE_CAPABILITIES } from "../connection/compatibility.ts";
import { environmentEndpointUrl } from "../environment/endpoint.ts";
import * as ClientCapabilities from "../platform/capabilities.ts";
import {
  executeEnvironmentHttpRequest,
  makeEnvironmentHttpApiGroupClient,
  RemoteEnvironmentAuthUndeclaredStatusError,
  type RemoteEnvironmentRequestError,
} from "../rpc/http.ts";

export { RemoteEnvironmentAuthUndeclaredStatusError } from "../rpc/http.ts";
export type RemoteEnvironmentAuthError = RemoteEnvironmentRequestError;

const DEFAULT_REMOTE_REQUEST_TIMEOUT_MS = 10_000;
const isUndeclaredStatusError = Schema.is(RemoteEnvironmentAuthUndeclaredStatusError);

const clientMetadataTokenExchangeFields = (
  clientMetadata: AuthClientPresentationMetadata | undefined,
) => {
  const displayOs = clientMetadata?.os;
  return {
    ...(clientMetadata?.label ? { client_label: clientMetadata.label } : {}),
    ...(clientMetadata?.deviceType ? { client_device_type: clientMetadata.deviceType } : {}),
    ...(displayOs && displayOs !== "unknown" && displayOs !== "other"
      ? { client_os: displayOs }
      : {}),
  };
};

/** A hash of the connecting device. Only the hash leaves the client. */
export interface ClientOwnerParams {
  readonly device?: string;
}

/** Tells the environment, for analytics, which device is connecting. */
export const readClientOwnerParams = Effect.gen(function* () {
  const device = yield* (yield* ClientCapabilities.AnalyticsDevice).id;
  return (
    Option.isSome(device) ? { device: hashTelemetryId(device.value) } : {}
  ) satisfies ClientOwnerParams;
});

export const appendClientConnectionParams = (
  url: URL,
  clientMetadata: AuthClientPresentationMetadata | undefined,
  connectionMethod?: ClientConnectionMethod,
  owners?: ClientOwnerParams,
): void => {
  if (clientMetadata?.surface) {
    url.searchParams.set("clientSurface", clientMetadata.surface);
  }
  if (clientMetadata?.appVersion) {
    url.searchParams.set("clientAppVersion", clientMetadata.appVersion);
  }
  if (clientMetadata?.deviceType) {
    const deviceType =
      clientMetadata.deviceType === "mobile"
        ? "phone"
        : clientMetadata.deviceType === "desktop" || clientMetadata.deviceType === "tablet"
          ? clientMetadata.deviceType
          : "unknown";
    url.searchParams.set("clientDeviceType", deviceType);
  }
  if (clientMetadata?.os) {
    url.searchParams.set("clientOs", clientMetadata.os);
  }
  if (clientMetadata?.surface === "web") {
    if (clientMetadata.webDeployment) {
      url.searchParams.set("clientWebDeployment", clientMetadata.webDeployment);
    }
    if (clientMetadata.browser) {
      url.searchParams.set("clientBrowser", clientMetadata.browser);
    }
  }
  if (clientMetadata?.surface === "mobile") {
    if (clientMetadata.osMajorVersion !== undefined) {
      url.searchParams.set("clientOsMajorVersion", String(clientMetadata.osMajorVersion));
    }
    if (clientMetadata.deviceModel) {
      url.searchParams.set("clientDeviceModel", clientMetadata.deviceModel);
    }
  }
  if (connectionMethod) {
    url.searchParams.set("connectionMethod", connectionMethod);
  }
  if (owners?.device) {
    url.searchParams.set("clientDevice", owners.device);
  }
};

export const bootstrapRemoteBearerSession = Effect.fn(
  "clientRuntime.authorization.bootstrapRemoteBearerSession",
)(function* (input: {
  readonly httpBaseUrl: string;
  readonly credential: string;
  readonly scopes?: ReadonlyArray<AuthEnvironmentScope>;
  readonly clientMetadata?: AuthClientPresentationMetadata;
  readonly timeoutMs?: number;
}) {
  const client = yield* makeEnvironmentHttpApiGroupClient(input.httpBaseUrl, "auth");
  return yield* executeEnvironmentHttpRequest(
    environmentEndpointUrl(input.httpBaseUrl, "/oauth/token"),
    input.timeoutMs ?? DEFAULT_REMOTE_REQUEST_TIMEOUT_MS,
    client.token({
      headers: {},
      payload: {
        grant_type: AuthTokenExchangeGrantType,
        subject_token: input.credential,
        subject_token_type: AuthEnvironmentBootstrapTokenType,
        requested_token_type: AuthAccessTokenType,
        ...(input.scopes ? { scope: encodeOAuthScope(input.scopes) } : {}),
        ...clientMetadataTokenExchangeFields(input.clientMetadata),
      },
    }),
  ).pipe(
    // A followed redirect would hand the one-time code to an address nobody confirmed.
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
  );
});

export const fetchRemoteSessionState = Effect.fn(
  "clientRuntime.authorization.fetchRemoteSessionState",
)(function* (input: {
  readonly httpBaseUrl: string;
  readonly bearerToken: string;
  readonly timeoutMs?: number;
}) {
  const client = yield* makeEnvironmentHttpApiGroupClient(input.httpBaseUrl, "auth");
  return yield* executeEnvironmentHttpRequest(
    environmentEndpointUrl(input.httpBaseUrl, "/api/auth/session"),
    input.timeoutMs ?? DEFAULT_REMOTE_REQUEST_TIMEOUT_MS,
    client.session({
      headers: {
        authorization: `Bearer ${input.bearerToken}`,
      },
    }),
  );
});

/**
 * A connection learns here that the environment refused its session or this client's age.
 * Declaring capabilities lets the server name an expired session, which it hides from clients that
 * cannot decode the reason, and the wire revision lets it refuse a client too old for its data.
 */
const declareClientCapabilities = HttpClient.mapRequest((request) =>
  request.pipe(
    HttpClientRequest.setUrlParam(CLIENT_CAPABILITIES_QUERY_PARAM, CLIENT_WIRE_CAPABILITIES),
    HttpClientRequest.setUrlParam(CLIENT_WIRE_REVISION_QUERY_PARAM, String(CLIENT_WIRE_REVISION)),
  ),
);

const webSocketTicketPath = (use: AuthWebSocketTicketUse | undefined) =>
  use === undefined ? "/api/auth/websocket-ticket" : `/api/auth/websocket-ticket/${use}`;

/**
 * A server that predates ticket audiences has no `/:use` route and answers 404.
 * Its tickets are the unbound kind it always issued, so the bare path is the
 * right request there, not an error.
 */
const issueWebSocketTicketWithFallback = <E, R>(
  use: AuthWebSocketTicketUse | undefined,
  issue: (
    use: AuthWebSocketTicketUse | undefined,
  ) => Effect.Effect<AuthWebSocketTicketResult, E, R>,
  /** Runs before the second request. */
  askingAgain: Effect.Effect<void> = Effect.void,
) =>
  use === undefined
    ? issue(use)
    : issue(use).pipe(
        Effect.catchIf(
          (error) => isUndeclaredStatusError(error) && error.status === 404,
          () => Effect.andThen(askingAgain, issue(undefined)),
        ),
      );

export const issueRemoteWebSocketTicket = Effect.fn(
  "clientRuntime.authorization.issueRemoteWebSocketTicket",
)(function* (input: {
  readonly httpBaseUrl: string;
  readonly bearerToken: string;
  readonly use?: AuthWebSocketTicketUse;
  readonly timeoutMs?: number;
  /** Runs before the sign-in is sent a second time, to a server without ticket audiences. */
  readonly askingAgain?: Effect.Effect<void>;
}) {
  const client = yield* makeEnvironmentHttpApiGroupClient(input.httpBaseUrl, "auth").pipe(
    Effect.updateService(HttpClient.HttpClient, declareClientCapabilities),
  );
  const headers = { authorization: `Bearer ${input.bearerToken}` };
  return yield* issueWebSocketTicketWithFallback(
    input.use,
    (use) =>
      executeEnvironmentHttpRequest(
        environmentEndpointUrl(input.httpBaseUrl, webSocketTicketPath(use)),
        input.timeoutMs ?? DEFAULT_REMOTE_REQUEST_TIMEOUT_MS,
        use === undefined
          ? client.webSocketTicket({ headers })
          : client.webSocketTicketFor({ headers, params: { use } }),
      ),
    input.askingAgain,
  );
});

function rpcSocketUrl(wsBaseUrl: string): URL {
  const url = new URL(wsBaseUrl);
  if (url.pathname === "" || url.pathname === "/") {
    url.pathname = "/ws";
  }
  return url;
}

/** The socket's address with what this client says about itself, but nothing that signs it in. */
export const resolveRemoteWebSocketUrl = Effect.fn(
  "clientRuntime.authorization.resolveRemoteWebSocketUrl",
)(function* (input: {
  readonly wsBaseUrl: string;
  readonly clientMetadata?: AuthClientPresentationMetadata;
  readonly connectionMethod?: ClientConnectionMethod;
}) {
  const url = rpcSocketUrl(input.wsBaseUrl);
  appendClientConnectionParams(
    url,
    input.clientMetadata,
    input.connectionMethod,
    yield* readClientOwnerParams,
  );
  return url.toString();
});

export const resolveRemoteWebSocketConnectionUrl = Effect.fn(
  "clientRuntime.authorization.resolveRemoteWebSocketConnectionUrl",
)(function* (input: {
  readonly wsBaseUrl: string;
  readonly httpBaseUrl: string;
  readonly bearerToken: string;
  readonly clientMetadata?: AuthClientPresentationMetadata;
  readonly connectionMethod?: ClientConnectionMethod;
  readonly timeoutMs?: number;
  readonly askingAgain?: Effect.Effect<void>;
}) {
  const issued = yield* issueRemoteWebSocketTicket({
    httpBaseUrl: input.httpBaseUrl,
    bearerToken: input.bearerToken,
    use: "rpc",
    ...(input.timeoutMs ? { timeoutMs: input.timeoutMs } : {}),
    ...(input.askingAgain ? { askingAgain: input.askingAgain } : {}),
  });

  const url = rpcSocketUrl(input.wsBaseUrl);
  url.searchParams.set("wsTicket", Redacted.value(issued.ticket));
  return yield* resolveRemoteWebSocketUrl({ ...input, wsBaseUrl: url.toString() });
});
