import {
  McpSignInError,
  type McpSignInBeginInput,
  type McpSignInBeginResult,
  type McpSignInServer,
  type McpSignInStatus,
  type ResolvedMcpServer,
} from "@weave/contracts";
import type { McpProviderSessionTools } from "@weave/provider-core/server/mcpSession";
import { isLoopbackHost } from "@weave/shared/preview";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  type HttpClientResponse,
  type HttpMethod,
  HttpServer,
} from "effect/http";
import * as NetAddress from "effect/net/NetAddress";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import { base64UrlEncode, timingSafeEqualBase64Url } from "../auth/utils.ts";
import * as ServerSettings from "../serverSettings.ts";

/** Where the provider sends the browser back; the one-time `state` is its only credential. */
export const MCP_SIGN_IN_CALLBACK_PATH = "/api/mcp-sign-in/callback";
/** Agents reach a signed-in server here; the server adds the real token on the way out. */
export const MCP_SIGN_IN_PROXY_PREFIX = "/api/mcp-proxy";

const SIGN_INS_SECRET = "mcp-server-sign-ins";
const PROXY_SECRET = "mcp-server-sign-in-proxy";
const PENDING_TTL_MS = 10 * 60_000;
const MAX_PENDING = 32;
/** A token this close to its end is renewed before use. */
const REFRESH_AHEAD_MS = 60_000;
const REQUEST_TIMEOUT = "20 seconds";
/** Headers an MCP client sends that the server on the other side needs. */
const FORWARDED_HEADERS = [
  "accept",
  "content-type",
  "mcp-session-id",
  "mcp-protocol-version",
  "last-event-id",
];

const SignIn = Schema.Struct({
  name: Schema.String,
  url: Schema.String,
  clientId: Schema.String,
  clientSecret: Schema.optionalKey(Schema.String),
  tokenEndpoint: Schema.String,
  accessToken: Schema.String,
  refreshToken: Schema.optionalKey(Schema.String),
  /** Epoch milliseconds; absent when the provider gave no lifetime. */
  expiresAt: Schema.optionalKey(Schema.Number),
});
type SignIn = typeof SignIn.Type;
const Persisted = Schema.Record(Schema.String, SignIn);
const decodePersisted = Schema.decodeUnknownEffect(Schema.fromJsonString(Persisted));
const encodePersisted = Schema.encodeEffect(Schema.fromJsonString(Persisted));

const ResourceMetadata = Schema.Struct({
  authorization_servers: Schema.optionalKey(Schema.Array(Schema.String)),
  scopes_supported: Schema.optionalKey(Schema.Array(Schema.String)),
});
const AuthorizationServerMetadata = Schema.Struct({
  authorization_endpoint: Schema.String,
  token_endpoint: Schema.String,
  registration_endpoint: Schema.optionalKey(Schema.String),
});
const ClientRegistration = Schema.Struct({
  client_id: Schema.String,
  client_secret: Schema.optionalKey(Schema.String),
});
const TokenResponse = Schema.Struct({
  access_token: Schema.String,
  refresh_token: Schema.optionalKey(Schema.String),
  expires_in: Schema.optionalKey(Schema.Number),
});
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeResourceMetadata = Schema.decodeUnknownOption(ResourceMetadata);
const decodeAuthorizationServerMetadata = Schema.decodeUnknownOption(AuthorizationServerMetadata);
const decodeClientRegistration = Schema.decodeUnknownOption(ClientRegistration);
const decodeTokenResponse = Schema.decodeUnknownOption(TokenResponse);

interface Pending {
  readonly key: string;
  readonly server: McpSignInServer;
  readonly verifier: string;
  readonly clientId: string;
  readonly clientSecret: string | undefined;
  readonly tokenEndpoint: string;
  readonly redirectUri: string;
  readonly createdAt: number;
}

export class McpServerSignIn extends Context.Service<
  McpServerSignIn,
  {
    /** The status now, then again after each sign-in or sign-out. */
    readonly subscribe: () => Stream.Stream<McpSignInStatus>;
    /** Finds the server's sign-in page; nothing is stored until `complete`. */
    readonly begin: (
      input: McpSignInBeginInput,
    ) => Effect.Effect<McpSignInBeginResult, McpSignInError>;
    /** Trades the code the browser came back with for tokens and stores them. */
    readonly complete: (input: {
      readonly state: string;
      readonly code: string;
    }) => Effect.Effect<McpSignInServer, McpSignInError>;
    readonly signOut: (input: McpSignInServer) => Effect.Effect<void, McpSignInError>;
    /**
     * Points each signed-in URL server at this server's proxy, so an agent never holds the
     * real token and a renewed token needs no new session. Signing in or out changes the
     * fingerprint; renewing does not.
     */
    readonly route: (tools: McpProviderSessionTools) => Effect.Effect<McpProviderSessionTools>;
    /** Whether a request comes from one of this server's own sessions; `forward` checks it too. */
    readonly accepts: (authorization: string | undefined) => Effect.Effect<boolean>;
    /**
     * Sends an agent's request on with the stored token, renewing it once when the server
     * says it ran out. None when the caller is not one of this server's own sessions.
     */
    readonly forward: (input: {
      readonly key: string;
      readonly authorization: string | undefined;
      readonly method: HttpMethod.HttpMethod;
      readonly headers: Readonly<Record<string, string | undefined>>;
      readonly body: Uint8Array | undefined;
    }) => Effect.Effect<
      Option.Option<HttpClientResponse.HttpClientResponse>,
      McpSignInError,
      Scope.Scope
    >;
  }
>()("weave/mcp/McpServerSignIn") {}

const utf8 = new TextEncoder();
const text = new TextDecoder();
const bytesToHex = (bytes: Uint8Array): string =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

const parseUrl = (value: string): URL | undefined => {
  try {
    return new URL(value);
  } catch {
    return undefined;
  }
};

/**
 * An address a provider names for signing in, or undefined unless it is `https:`, or `http:` on
 * this computer.
 */
const providerAddress = (value: string): string | undefined => {
  const url = parseUrl(value);
  return url?.protocol === "https:" || (url?.protocol === "http:" && isLoopbackHost(url.hostname))
    ? url.href
    : undefined;
};

/** RFC 8414 and OpenID Connect discovery locations for an issuer, most specific first. */
const authorizationServerMetadataUrls = (issuer: URL): ReadonlyArray<string> => {
  const path = issuer.pathname.replace(/\/+$/, "");
  return path === ""
    ? [
        `${issuer.origin}/.well-known/oauth-authorization-server`,
        `${issuer.origin}/.well-known/openid-configuration`,
      ]
    : [
        `${issuer.origin}/.well-known/oauth-authorization-server${path}`,
        `${issuer.origin}/.well-known/openid-configuration${path}`,
        `${issuer.origin}${path}/.well-known/openid-configuration`,
      ];
};

const make = Effect.gen(function* () {
  const settings = yield* ServerSettings.ServerSettingsService;
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const random = yield* SecureRandom.SecureRandom;
  const digest = yield* Digest.Digest;
  const httpServer = yield* HttpServer.HttpServer;
  const client = HttpClient.withScope(yield* HttpClient.HttpClient);
  const mutations = yield* Semaphore.make(1);
  const changes = yield* PubSub.sliding<void>(1);

  const localOrigin = NetAddress.isInetAddress(httpServer.address)
    ? `http://${
        NetAddress.isUnspecified(httpServer.address.address)
          ? "127.0.0.1"
          : NetAddress.formatUrlHostString(NetAddress.formatIp(httpServer.address.address))
      }:${httpServer.address.port}`
    : "http://127.0.0.1";

  const loaded = yield* secrets.get(SIGN_INS_SECRET).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.succeed({}),
        onSome: (bytes) => decodePersisted(text.decode(bytes)),
      }),
    ),
    // A damaged file must not take the server down; the user signs in again.
    Effect.catch((cause) =>
      Effect.logWarning("Could not read MCP server sign-ins; starting with none.", {
        cause: cause._tag,
      }).pipe(Effect.as({})),
    ),
  );
  const signIns = new Map<string, SignIn>(Object.entries(loaded));
  const pending = new Map<string, Pending>();
  /** The headers Settings gives each routed server, from the latest `route`. */
  const extraHeaders = new Map<string, Readonly<Record<string, string>>>();
  const proxySecret = yield* secrets
    .getOrCreateRandom(PROXY_SECRET, 32)
    .pipe(Effect.map(base64UrlEncode), Effect.orDie);

  const sha256 = (value: string) =>
    digest.digest(Digest.sha256, utf8.encode(value)).pipe(Effect.orDie);
  const keyOf = (server: McpSignInServer) =>
    sha256(`${server.name}\n${server.url}`).pipe(
      Effect.map((bytes) => bytesToHex(bytes).slice(0, 32)),
    );
  const token = (bytes: number) => random.randomBytes(bytes).pipe(Effect.map(base64UrlEncode));

  const save = Effect.gen(function* () {
    const encoded = yield* encodePersisted(Object.fromEntries(signIns));
    yield* secrets.set(SIGN_INS_SECRET, utf8.encode(encoded));
  }).pipe(Effect.mapError((cause) => new McpSignInError({ reason: "storage", cause })));
  const emit = PubSub.publish(changes, undefined).pipe(Effect.asVoid);
  const status = Effect.sync((): McpSignInStatus => ({
    signedIn: [...signIns.values()]
      .map(({ name, url }) => ({ name, url }))
      .toSorted((left, right) => left.name.localeCompare(right.name)),
  }));

  // Requests here carry codes, verifiers and tokens, so none of them reach a trace.
  const untraced = Effect.provideService(HttpClient.TracerDisabledWhen, () => true);
  const send = (request: HttpClientRequest.HttpClientRequest) =>
    client.execute(request).pipe(untraced);

  /** The JSON a discovery document holds, or None when the server has none there. */
  const getJson = (url: string) =>
    send(
      HttpClientRequest.get(url).pipe(HttpClientRequest.setHeader("accept", "application/json")),
    ).pipe(
      Effect.flatMap((response) =>
        response.status === 200 ? Effect.asSome(response.json) : Effect.succeedNone,
      ),
      Effect.scoped,
      Effect.timeoutOption(REQUEST_TIMEOUT),
      Effect.map(Option.flatten),
      Effect.orElseSucceed(() => Option.none<unknown>()),
    );

  const postJson = Effect.fnUntraced(
    function* (address: string, body: string, contentType: string) {
      // Checked here as well, for the address a sign-in was stored with.
      const url = providerAddress(address);
      if (url === undefined) return yield* new McpSignInError({ reason: "rejected" });
      const response = yield* send(
        HttpClientRequest.post(url).pipe(
          HttpClientRequest.setHeader("accept", "application/json"),
          HttpClientRequest.bodyText(body, contentType),
        ),
      ).pipe(
        // A redirect could lead to an address nobody checked, with the code or token in the body.
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
      );
      if (response.status < 200 || response.status >= 300) {
        return yield* new McpSignInError({ reason: "rejected" });
      }
      return yield* response.json;
    },
    Effect.scoped,
    Effect.timeoutOrElse({
      duration: REQUEST_TIMEOUT,
      orElse: () => Effect.fail(new McpSignInError({ reason: "unreachable" })),
    }),
    Effect.mapError((cause) =>
      cause._tag === "McpSignInError"
        ? cause
        : new McpSignInError({ reason: "unreachable", cause }),
    ),
  );

  const firstJson = Effect.fnUntraced(function* <A>(
    urls: ReadonlyArray<string>,
    decode: (value: unknown) => Option.Option<A>,
  ) {
    for (const url of urls) {
      const decoded = Option.flatMap(yield* getJson(url), decode);
      if (Option.isSome(decoded)) return decoded;
    }
    return Option.none<A>();
  });

  /** Whether Settings still has this name with this URL, here or in any project. */
  const configured = Effect.fnUntraced(function* (server: McpSignInServer) {
    const current = yield* settings.getSettings.pipe(
      Effect.mapError((cause) => new McpSignInError({ reason: "storage", cause })),
    );
    const scopes = [
      current.mcpServers,
      ...Object.values(current.projectSettingsOverrides).map((entry) => entry.mcpServers ?? {}),
    ];
    return scopes.some((servers) => {
      const transport = servers[server.name]?.transport;
      return transport?.type === "http" && transport.url === server.url;
    });
  });

  const begin = Effect.fn("McpServerSignIn.begin")(function* (input: McpSignInBeginInput) {
    const server = { name: input.name, url: input.url };
    const resource = parseUrl(server.url);
    if (resource === undefined || !(yield* configured(server))) {
      return yield* new McpSignInError({ reason: "serverNotFound" });
    }
    const redirect = parseUrl(input.redirectOrigin ?? localOrigin);
    if (redirect === undefined || !["http:", "https:"].includes(redirect.protocol)) {
      return yield* new McpSignInError({ reason: "invalidRedirect" });
    }
    const redirectUri = `${redirect.origin}${MCP_SIGN_IN_CALLBACK_PATH}`;

    // An MCP server that wants a sign-in answers 401 and may say where its metadata is.
    const challenge = yield* send(
      HttpClientRequest.get(server.url).pipe(
        HttpClientRequest.setHeader("accept", "application/json, text/event-stream"),
      ),
    ).pipe(
      Effect.map((response) => response.headers["www-authenticate"] ?? ""),
      Effect.scoped,
      Effect.timeoutOrElse({
        duration: REQUEST_TIMEOUT,
        orElse: () => Effect.fail(new McpSignInError({ reason: "unreachable" })),
      }),
      Effect.mapError((cause) =>
        cause._tag === "McpSignInError"
          ? cause
          : new McpSignInError({ reason: "unreachable", cause }),
      ),
    );
    const advertised = /resource_metadata="([^"]+)"/.exec(challenge)?.[1];
    const resourcePath = resource.pathname.replace(/\/+$/, "");
    const resourceMetadata = yield* firstJson(
      [
        ...(advertised === undefined || parseUrl(advertised) === undefined ? [] : [advertised]),
        `${resource.origin}/.well-known/oauth-protected-resource${resourcePath}`,
        `${resource.origin}/.well-known/oauth-protected-resource`,
      ],
      decodeResourceMetadata,
    );
    // Servers older than protected-resource metadata are their own authorization server.
    const issuer =
      parseUrl(
        Option.getOrUndefined(resourceMetadata)?.authorization_servers?.[0] ?? resource.origin,
      ) ?? resource;
    const metadata = yield* firstJson(
      authorizationServerMetadataUrls(issuer),
      decodeAuthorizationServerMetadata,
    );
    if (Option.isNone(metadata) || metadata.value.registration_endpoint === undefined) {
      return yield* new McpSignInError({ reason: "notSupported" });
    }
    const authorizationEndpoint = providerAddress(metadata.value.authorization_endpoint);
    const tokenEndpoint = providerAddress(metadata.value.token_endpoint);
    const registrationEndpoint = providerAddress(metadata.value.registration_endpoint);
    if (
      authorizationEndpoint === undefined ||
      tokenEndpoint === undefined ||
      registrationEndpoint === undefined
    ) {
      return yield* new McpSignInError({ reason: "notSupported" });
    }
    const scope =
      /scope="([^"]+)"/.exec(challenge)?.[1] ??
      Option.getOrUndefined(resourceMetadata)?.scopes_supported?.join(" ");
    const registration = decodeClientRegistration(
      yield* postJson(
        registrationEndpoint,
        encodeJson({
          client_name: "Weavewing",
          redirect_uris: [redirectUri],
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          token_endpoint_auth_method: "none",
          ...(scope === undefined ? {} : { scope }),
        }),
        "application/json",
      ).pipe(
        Effect.mapError((cause) =>
          cause.reason === "rejected" ? new McpSignInError({ reason: "notSupported" }) : cause,
        ),
      ),
    );
    if (Option.isNone(registration)) return yield* new McpSignInError({ reason: "notSupported" });

    const verifier = yield* token(32);
    const state = yield* token(24);
    const codeChallenge = base64UrlEncode(yield* sha256(verifier));
    const now = yield* Clock.currentTimeMillis;
    for (const [known, entry] of pending) {
      if (now - entry.createdAt > PENDING_TTL_MS) pending.delete(known);
    }
    // Insertion order is age order, so the oldest unfinished attempt gives way.
    while (pending.size >= MAX_PENDING) pending.delete(pending.keys().next().value!);
    pending.set(state, {
      key: yield* keyOf(server),
      server,
      verifier,
      clientId: registration.value.client_id,
      clientSecret: registration.value.client_secret,
      tokenEndpoint,
      redirectUri,
      createdAt: now,
    });
    const authorizationUrl = new URL(authorizationEndpoint);
    for (const [name, value] of Object.entries({
      response_type: "code",
      client_id: registration.value.client_id,
      redirect_uri: redirectUri,
      state,
      code_challenge: codeChallenge,
      code_challenge_method: "S256",
      resource: server.url,
      ...(scope === undefined ? {} : { scope }),
    })) {
      authorizationUrl.searchParams.set(name, value);
    }
    return { authorizationUrl: authorizationUrl.toString() };
  });

  const requestTokens = Effect.fnUntraced(function* (
    signIn: Pick<SignIn, "clientId" | "clientSecret" | "tokenEndpoint" | "url">,
    grant: Readonly<Record<string, string>>,
  ) {
    const response = decodeTokenResponse(
      yield* postJson(
        signIn.tokenEndpoint,
        new URLSearchParams({
          ...grant,
          client_id: signIn.clientId,
          ...(signIn.clientSecret === undefined ? {} : { client_secret: signIn.clientSecret }),
          resource: signIn.url,
        }).toString(),
        "application/x-www-form-urlencoded",
      ),
    );
    if (Option.isNone(response)) return yield* new McpSignInError({ reason: "rejected" });
    const now = yield* Clock.currentTimeMillis;
    return {
      accessToken: response.value.access_token,
      refreshToken: response.value.refresh_token,
      expiresAt:
        response.value.expires_in === undefined
          ? undefined
          : now + response.value.expires_in * 1000,
    };
  });

  const store = (key: string, signIn: SignIn) =>
    mutations.withPermits(1)(
      Effect.gen(function* () {
        signIns.set(key, signIn);
        yield* save;
      }),
    );

  const complete = Effect.fn("McpServerSignIn.complete")(function* (input: {
    readonly state: string;
    readonly code: string;
  }) {
    const attempt = pending.get(input.state);
    // One use: a replayed callback finds nothing.
    pending.delete(input.state);
    const now = yield* Clock.currentTimeMillis;
    if (attempt === undefined || now - attempt.createdAt > PENDING_TTL_MS) {
      return yield* new McpSignInError({ reason: "expired" });
    }
    const base = {
      name: attempt.server.name,
      url: attempt.server.url,
      clientId: attempt.clientId,
      ...(attempt.clientSecret === undefined ? {} : { clientSecret: attempt.clientSecret }),
      tokenEndpoint: attempt.tokenEndpoint,
    };
    const tokens = yield* requestTokens(base, {
      grant_type: "authorization_code",
      code: input.code,
      redirect_uri: attempt.redirectUri,
      code_verifier: attempt.verifier,
    });
    yield* store(attempt.key, {
      ...base,
      accessToken: tokens.accessToken,
      ...(tokens.refreshToken === undefined ? {} : { refreshToken: tokens.refreshToken }),
      ...(tokens.expiresAt === undefined ? {} : { expiresAt: tokens.expiresAt }),
    });
    yield* emit;
    return attempt.server;
  });

  const signOut = Effect.fn("McpServerSignIn.signOut")(function* (input: McpSignInServer) {
    const key = yield* keyOf(input);
    yield* mutations.withPermits(1)(
      Effect.gen(function* () {
        if (!signIns.delete(key)) return;
        extraHeaders.delete(key);
        yield* save;
      }),
    );
    yield* emit;
  });

  /** A usable token; renews first when `stale` is the one held or it is about to run out. */
  const accessToken = (key: string, stale?: string) =>
    mutations.withPermits(1)(
      Effect.gen(function* () {
        const signIn = signIns.get(key);
        if (signIn === undefined) return Option.none<string>();
        const now = yield* Clock.currentTimeMillis;
        const due =
          signIn.accessToken === stale ||
          (signIn.expiresAt !== undefined && signIn.expiresAt - now < REFRESH_AHEAD_MS);
        if (!due || signIn.refreshToken === undefined) {
          return signIn.accessToken === stale ? Option.none() : Option.some(signIn.accessToken);
        }
        const tokens = yield* requestTokens(signIn, {
          grant_type: "refresh_token",
          refresh_token: signIn.refreshToken,
        });
        const { expiresAt: _expired, ...kept } = signIn;
        signIns.set(key, {
          ...kept,
          accessToken: tokens.accessToken,
          // A provider that does not rotate refresh tokens sends none back.
          ...(tokens.refreshToken === undefined ? {} : { refreshToken: tokens.refreshToken }),
          ...(tokens.expiresAt === undefined ? {} : { expiresAt: tokens.expiresAt }),
        });
        yield* save;
        return Option.some(tokens.accessToken);
      }),
    );

  const route = Effect.fn("McpServerSignIn.route")(function* (tools: McpProviderSessionTools) {
    if (signIns.size === 0) return tools;
    let routed = false;
    const servers: ResolvedMcpServer[] = [];
    for (const server of tools.servers) {
      if (server.transport.type !== "http") {
        servers.push(server);
        continue;
      }
      const key = yield* keyOf({ name: server.name, url: server.transport.url });
      if (!signIns.has(key)) {
        servers.push(server);
        continue;
      }
      routed = true;
      extraHeaders.set(
        key,
        Object.fromEntries(
          server.transport.headers
            .filter((header) => header.name.toLowerCase() !== "authorization")
            .map((header) => [header.name.toLowerCase(), header.value]),
        ),
      );
      servers.push({
        name: server.name,
        transport: {
          type: "http",
          url: `${localOrigin}${MCP_SIGN_IN_PROXY_PREFIX}/${key}`,
          headers: [{ name: "Authorization", value: `Bearer ${proxySecret}`, sensitive: true }],
        },
      });
    }
    if (!routed) return tools;
    const fingerprint = bytesToHex(
      yield* sha256(
        encodeJson({
          servers,
          disabledSkills: tools.disabledSkills,
          onRequestMcpServers: tools.onRequestMcpServers ?? [],
        }),
      ),
    );
    return { ...tools, servers, fingerprint };
  });

  const accepts = (authorization: string | undefined) =>
    Effect.sync(() => {
      const presented = /^Bearer (.+)$/i.exec(authorization ?? "")?.[1];
      return presented !== undefined && timingSafeEqualBase64Url(presented, proxySecret);
    });

  const forward: McpServerSignIn["Service"]["forward"] = Effect.fn("McpServerSignIn.forward")(
    function* (input) {
      if (!(yield* accepts(input.authorization))) return Option.none();
      const signIn = signIns.get(input.key);
      if (signIn === undefined) return Option.none();
      const headers: Record<string, string> = { ...extraHeaders.get(input.key) };
      for (const name of FORWARDED_HEADERS) {
        const value = input.headers[name];
        if (value !== undefined) headers[name] = value;
      }
      const attempt = (bearer: string) =>
        send(
          HttpClientRequest.make(input.method)(signIn.url).pipe(
            HttpClientRequest.setHeaders({ ...headers, authorization: `Bearer ${bearer}` }),
            input.body === undefined
              ? (self) => self
              : HttpClientRequest.bodyUint8Array(input.body, headers["content-type"]),
          ),
        ).pipe(Effect.mapError((cause) => new McpSignInError({ reason: "unreachable", cause })));
      const first = yield* accessToken(input.key);
      if (Option.isNone(first)) return yield* new McpSignInError({ reason: "rejected" });
      const response = yield* attempt(first.value);
      if (response.status !== 401) return Option.some(response);
      // The server may end a token before the lifetime it gave; renew once and try again.
      const renewed = yield* accessToken(input.key, first.value).pipe(Effect.option);
      const next = Option.flatten(renewed);
      return Option.some(Option.isNone(next) ? response : yield* attempt(next.value));
    },
  );

  return McpServerSignIn.of({
    subscribe: () =>
      Stream.unwrap(
        Effect.gen(function* () {
          const subscription = yield* PubSub.subscribe(changes);
          return Stream.fromEffect(status).pipe(
            Stream.concat(
              Stream.fromSubscription(subscription).pipe(Stream.mapEffect(() => status)),
            ),
          );
        }),
      ),
    begin,
    complete,
    signOut,
    route,
    accepts,
    forward,
  });
});

export const layer = Layer.effect(McpServerSignIn, make);
