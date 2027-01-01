// @effect-diagnostics nodeBuiltinImport:off
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeNet from "node:net";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  CLIENT_CAPABILITIES_QUERY_PARAM,
  CLIENT_WIRE_REVISION,
  CLIENT_WIRE_REVISION_QUERY_PARAM,
  EXPIRED_CREDENTIAL_REASON_CAPABILITY,
  MINIMUM_CLIENT_WIRE_REVISION,
  AuthTokenExchangeGrantType,
  AuthEnvironmentBootstrapTokenType,
  AuthAccessTokenType,
  AuthAccessWriteScope,
  EnvironmentHttpApi,
} from "@weave/contracts";
import { expect, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Etag from "effect/http/Etag";
import * as HttpPlatform from "effect/http/HttpPlatform";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpServer from "effect/http/HttpServer";
import * as UrlParams from "effect/http/UrlParams";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as Tracer from "effect/Tracer";
import * as AuthAttemptBackoff from "./AuthAttemptBackoff.ts";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ConnectionAttemptLog from "./ConnectionAttemptLog.ts";
import * as EnvironmentAuth from "./EnvironmentAuth.ts";
import { makeDpopKey } from "./dpop.testkit.ts";
import * as ServerSecretStore from "./ServerSecretStore.ts";
import * as AuthHttp from "./http.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ServerHttp from "../http.ts";

const DEV_TOKEN = "reusable-dev-auth-token-that-is-long-enough";
class AuthTestApi extends HttpApi.make("environment").add(EnvironmentHttpApi.groups.auth) {}

const layerConfig = Layer.effect(
  ServerConfig.ServerConfig,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    return {
      ...config,
      mode: "web",
      devUrl: new URL("http://127.0.0.1:5173"),
      devAuthToken: Redacted.make(DEV_TOKEN),
    } satisfies ServerConfig.ServerConfig["Service"];
  }),
).pipe(Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "weave-auth-http-test-" })));

const layerEnvironmentAuth = EnvironmentAuth.layer.pipe(
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provide(SqlitePersistence.layerMemory),
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(ServerEnvironment.layerIdentity),
  Layer.provide(layerConfig),
);
const layerRoutes = HttpApiBuilder.layer(AuthTestApi).pipe(
  Layer.provide(AuthHttp.layer),
  Layer.provide(AuthHttp.layerAuthenticatedAuth),
  Layer.provideMerge(layerEnvironmentAuth),
  Layer.provide(layerConfig),
  Layer.provideMerge(
    HttpPlatform.layer.pipe(
      Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      Layer.provideMerge(Etag.layerWeak),
    ),
  ),
  Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const postJson = (path: string, body: unknown, headers?: Readonly<Record<string, string>>) =>
  new Request(`http://127.0.0.1${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: encodeJson(body),
  });

it.effect("sets the selected browser session cookies through the HTTP route", () =>
  Effect.gen(function* () {
    const random = yield* SecureRandom.SecureRandom;
    const unusedSecretStore = ServerSecretStore.ServerSecretStore.of({
      get: () => Effect.succeedNone,
      set: () => Effect.void,
      create: () => Effect.void,
      getOrCreateRandom: () => Effect.die("Not used by these routes."),
      remove: () => Effect.void,
    });
    const requestContext = Context.make(SecureRandom.SecureRandom, random).pipe(
      Context.add(ServerSecretStore.ServerSecretStore, unusedSecretStore),
    );
    return yield* Effect.acquireUseRelease(
      Effect.sync(
        () =>
          [
            HttpRouter.toWebHandler(layerRoutes, { disableLogger: true }),
            HttpRouter.toWebHandler(layerRoutes, { disableLogger: true }),
          ] as const,
      ),
      ([environmentA, environmentB]) =>
        Effect.promise(async () => {
          const devResponse = await environmentA.handler(
            postJson("/api/auth/browser-session", { credential: DEV_TOKEN }),
            requestContext,
          );
          expect(devResponse.status).toBe(200);
          const retiredScopeResponse = await environmentA.handler(
            new Request("http://127.0.0.1/oauth/token", {
              method: "POST",
              body: new URLSearchParams({
                grant_type: AuthTokenExchangeGrantType,
                subject_token: DEV_TOKEN,
                subject_token_type: AuthEnvironmentBootstrapTokenType,
                requested_token_type: AuthAccessTokenType,
                scope: "review:write",
              }),
            }),
            requestContext,
          );
          expect(retiredScopeResponse.status).toBe(400);
          expect(await retiredScopeResponse.json()).toMatchObject({ reason: "invalid_scope" });

          const devCookies = devResponse.headers.getSetCookie();
          const devCookie = devCookies.find((cookie) => cookie.startsWith("weave_dev_session_"));
          expect(devCookie).toContain("HttpOnly");
          expect(devCookie).toContain(`=${DEV_TOKEN};`);
          expect(devCookies).toContainEqual(
            expect.stringMatching(/^weave_session_[^=]*=;.*Max-Age=0/),
          );
          expect(devCookies.filter((cookie) => /;\s*Secure/i.test(cookie))).toEqual([]);
          const httpsResponse = await environmentA.handler(
            postJson(
              "/api/auth/browser-session",
              { credential: DEV_TOKEN },
              { "x-forwarded-proto": "https" },
            ),
            requestContext,
          );
          const httpsCookies = httpsResponse.headers.getSetCookie();
          expect(httpsCookies).toHaveLength(2);
          for (const cookie of httpsCookies) expect(cookie).toMatch(/;\s*Secure/i);
          const devCookieHeader = devCookie?.split(";", 1)[0] ?? "";
          const environmentBSession = await environmentB.handler(
            new Request("http://127.0.0.1/api/auth/session", {
              headers: { cookie: devCookieHeader },
            }),
            requestContext,
          );
          expect(environmentBSession.status).toBe(200);
          expect(await environmentBSession.json()).toMatchObject({ authenticated: true });

          const pairingResponse = await environmentA.handler(
            postJson(
              "/api/auth/pairing-token",
              { scopes: ["orchestration:read"] },
              { cookie: devCookieHeader },
            ),
            requestContext,
          );
          expect(pairingResponse.status).toBe(200);
          const pairing = (await pairingResponse.json()) as { credential: string };
          const restrictedResponse = await environmentA.handler(
            postJson("/api/auth/browser-session", { credential: pairing.credential }),
            requestContext,
          );
          expect(restrictedResponse.status).toBe(200);
          const restrictedCookies = restrictedResponse.headers.getSetCookie();
          expect(restrictedCookies).toHaveLength(1);
          expect(restrictedCookies[0]).toMatch(/^weave_session_/);
          expect(restrictedCookies[0]).not.toContain("weave_dev_session_");
        }),
      ([environmentA, environmentB]) =>
        Effect.promise(() => Promise.all([environmentA.dispose(), environmentB.dispose()])),
    );
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect.each(["DPoP", "dpop"])("challenges a refused %s request with DPoP", (scheme) =>
  Effect.gen(function* () {
    const random = yield* SecureRandom.SecureRandom;
    const unusedSecretStore = ServerSecretStore.ServerSecretStore.of({
      get: () => Effect.succeedNone,
      set: () => Effect.void,
      create: () => Effect.void,
      getOrCreateRandom: () => Effect.die("Not used by these routes."),
      remove: () => Effect.void,
    });
    const requestContext = Context.make(SecureRandom.SecureRandom, random).pipe(
      Context.add(ServerSecretStore.ServerSecretStore, unusedSecretStore),
    );
    return yield* Effect.acquireUseRelease(
      Effect.sync(() => HttpRouter.toWebHandler(layerRoutes, { disableLogger: true })),
      (environment) =>
        Effect.promise(async () => {
          const refused = await environment.handler(
            postJson(
              "/api/auth/pairing-token",
              { scopes: ["orchestration:read"] },
              { authorization: `${scheme} not-a-valid-token` },
            ),
            requestContext,
          );
          expect(refused.status).toBe(401);
          expect(refused.headers.get("www-authenticate")).toBe("DPoP");
        }),
      (environment) => Effect.promise(() => environment.dispose()),
    );
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.live("names the route in a request's trace, never what its address carries", () => {
  const spans: Array<Tracer.NativeSpan> = [];
  const tracer = Tracer.make({
    span: (options) => {
      const span = new Tracer.NativeSpan(options);
      spans.push(span);
      return span;
    },
  });
  return Effect.gen(function* () {
    yield* Layer.build(
      HttpRouter.serve(layerRoutes, { disableLogger: true, disableListenLog: true }).pipe(
        Layer.provide(Layer.succeed(Tracer.Tracer, tracer)),
      ),
    );
    const client = yield* HttpClient.HttpClient;
    const refused = yield* client.post("/oauth/token?hint=private-hint", {
      body: HttpBody.urlParams(
        UrlParams.fromInput({
          grant_type: AuthTokenExchangeGrantType,
          subject_token: "private-token",
          subject_token_type: AuthEnvironmentBootstrapTokenType,
          requested_token_type: AuthAccessTokenType,
        }),
      ),
    });
    expect(refused.status).toBe(401);
    const named = spans.flatMap((span) => span.attributes.get("environment.endpoint") ?? []);
    expect(named).toEqual(["token"]);
  }).pipe(
    Effect.scoped,
    Effect.provide(
      Layer.mergeAll(
        NodeHttpServer.layerTest,
        NodeServices.layer,
        NodeCrypto.layer,
        Layer.mock(ServerSecretStore.ServerSecretStore)({ get: () => Effect.succeedNone }),
      ),
    ),
  );
});

// The web handler runs on its own runtime, so proofs need wall-clock time.
it.live("checks token-endpoint DPoP proofs without writing replay state", () =>
  Effect.gen(function* () {
    const random = yield* SecureRandom.SecureRandom;
    const written: Array<string> = [];
    const recordingSecretStore = ServerSecretStore.ServerSecretStore.of({
      get: () => Effect.succeedNone,
      set: () => Effect.void,
      create: (name) => Effect.sync(() => void written.push(name)),
      getOrCreateRandom: () => Effect.die("Not used by these routes."),
      remove: () => Effect.void,
    });
    const requestContext = Context.make(SecureRandom.SecureRandom, random).pipe(
      Context.add(ServerSecretStore.ServerSecretStore, recordingSecretStore),
    );
    const url = "http://127.0.0.1/oauth/token";
    const key = makeDpopKey();
    const iat = Math.floor((yield* DateTime.now).epochMilliseconds / 1_000);
    const tokenRequest = (subjectToken: string, proof: string) =>
      new Request(url, {
        method: "POST",
        headers: { host: "127.0.0.1", dpop: proof },
        body: new URLSearchParams({
          grant_type: AuthTokenExchangeGrantType,
          subject_token: subjectToken,
          subject_token_type: AuthEnvironmentBootstrapTokenType,
          requested_token_type: AuthAccessTokenType,
        }),
      });
    return yield* Effect.acquireUseRelease(
      Effect.sync(() => HttpRouter.toWebHandler(layerRoutes, { disableLogger: true })),
      (environment) =>
        Effect.promise(async () => {
          const unknownToken = await environment.handler(
            tokenRequest("not-a-pairing-token", key.sign({ method: "POST", url, token: "", iat })),
            requestContext,
          );
          expect(unknownToken.status).toBe(401);
          expect(await unknownToken.json()).not.toHaveProperty("dpopFailureReason");

          const accepted = await environment.handler(
            tokenRequest(DEV_TOKEN, key.sign({ method: "POST", url, token: "", iat })),
            requestContext,
          );
          expect(accepted.status).toBe(200);
          expect(await accepted.json()).toMatchObject({ token_type: "DPoP" });

          const badProof = await environment.handler(
            tokenRequest(DEV_TOKEN, "not-a-proof"),
            requestContext,
          );
          expect(badProof.status).toBe(401);
          expect(badProof.headers.get("www-authenticate")).toBe("DPoP");
          expect(written).toEqual([]);
        }),
      (environment) => Effect.promise(() => environment.dispose()),
    );
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect.each([
  ["/api/auth/websocket-ticket", "invalid_credential"],
  [`/ws?${CLIENT_CAPABILITIES_QUERY_PARAM}=automations`, "invalid_credential"],
  [
    `/api/auth/websocket-ticket?${CLIENT_CAPABILITIES_QUERY_PARAM}=automations,${EXPIRED_CREDENTIAL_REASON_CAPABILITY}`,
    "expired_credential",
  ],
] as const)("answers an expired session on %s with %s", ([path, expected]) =>
  Effect.gen(function* () {
    const error = yield* Effect.flip(
      AuthHttp.failEnvironmentAuthInvalid("expired_credential").pipe(
        Effect.provideService(
          HttpServerRequest.HttpServerRequest,
          HttpServerRequest.fromWeb(new Request(`http://127.0.0.1${path}`)),
        ),
      ),
    );
    expect(error.reason).toBe(expected);
  }),
);

const refusalAt = (path: string, minimum: number) =>
  AuthHttp.refuseOutdatedClient(minimum).pipe(
    Effect.provideService(
      HttpServerRequest.HttpServerRequest,
      HttpServerRequest.fromWeb(new Request(`http://127.0.0.1${path}`)),
    ),
    Effect.flip,
    Effect.option,
  );

it.effect("refuses a client below the minimum wire revision, naming the minimum", () =>
  Effect.gen(function* () {
    const refusal = yield* refusalAt(
      `/api/auth/websocket-ticket?${CLIENT_WIRE_REVISION_QUERY_PARAM}=1`,
      2,
    );
    expect(Option.getOrThrow(refusal)).toMatchObject({
      _tag: "EnvironmentClientOutOfDateError",
      code: "client_out_of_date",
      minimumClientWireRevision: 2,
    });
  }),
);

it.effect("refuses a client that declares no revision as an invalid credential", () =>
  Effect.gen(function* () {
    const refusal = yield* refusalAt("/api/auth/websocket-ticket", 1);
    expect(Option.getOrThrow(refusal)).toMatchObject({
      _tag: "EnvironmentAuthInvalidError",
      reason: "invalid_credential",
    });
  }),
);

it.effect("accepts this build's clients and clients that predate revisions", () =>
  Effect.gen(function* () {
    expect(
      yield* refusalAt(
        `/api/auth/websocket-ticket?${CLIENT_WIRE_REVISION_QUERY_PARAM}=${CLIENT_WIRE_REVISION}`,
        MINIMUM_CLIENT_WIRE_REVISION,
      ),
    ).toEqual(Option.none());
    expect(yield* refusalAt("/api/auth/websocket-ticket", MINIMUM_CLIENT_WIRE_REVISION)).toEqual(
      Option.none(),
    );
  }),
);

// Served in this test's scope so the test and the routes share one session store.
it.live("answers an expired session's ticket request by what the client declared", () =>
  Effect.gen(function* () {
    const context = yield* Layer.build(
      HttpRouter.serve(layerRoutes, { disableLogger: true, disableListenLog: true }).pipe(
        Layer.provideMerge(layerEnvironmentAuth),
      ),
    );
    const auth = Context.get(context, EnvironmentAuth.EnvironmentAuth);
    // A session that expires as it is issued, so the route sees it expired without waiting.
    const expired = yield* auth.issueSession({ ttl: Duration.millis(1) });
    const client = yield* HttpClient.HttpClient;
    const reasonFor = (query: string) =>
      client
        .post(`/api/auth/websocket-ticket${query}`, {
          headers: { authorization: `Bearer ${expired.token}` },
        })
        .pipe(
          Effect.flatMap((response) =>
            response.json.pipe(
              Effect.map((body) => [response.status, (body as { reason?: string }).reason]),
            ),
          ),
          Effect.orDie,
        );

    expect(yield* reasonFor("")).toEqual([401, "invalid_credential"]);
    expect(
      yield* reasonFor(
        `?${CLIENT_CAPABILITIES_QUERY_PARAM}=${EXPIRED_CREDENTIAL_REASON_CAPABILITY}`,
      ),
    ).toEqual([401, "expired_credential"]);
  }).pipe(
    Effect.scoped,
    Effect.provide(
      Layer.mergeAll(
        NodeHttpServer.layerTest,
        NodeServices.layer,
        NodeCrypto.layer,
        Layer.succeed(
          ServerSecretStore.ServerSecretStore,
          ServerSecretStore.ServerSecretStore.of({
            get: () => Effect.succeedNone,
            set: () => Effect.void,
            create: () => Effect.void,
            getOrCreateRandom: () => Effect.die("Not used by these routes."),
            remove: () => Effect.void,
          }),
        ),
      ),
    ),
  ),
);

// The web handler runs on its own runtime, so this test shares one built auth context with it.
it.live("records refused exchanges and scopes from the real routes without storing a code", () =>
  Effect.gen(function* () {
    const random = yield* SecureRandom.SecureRandom;
    const unusedSecretStore = ServerSecretStore.ServerSecretStore.of({
      get: () => Effect.succeedNone,
      set: () => Effect.void,
      create: () => Effect.void,
      getOrCreateRandom: () => Effect.die("Not used by these routes."),
      remove: () => Effect.void,
    });
    const requestContext = Context.make(SecureRandom.SecureRandom, random).pipe(
      Context.add(ServerSecretStore.ServerSecretStore, unusedSecretStore),
    );
    const auth = yield* Layer.build(
      EnvironmentAuth.layer.pipe(
        Layer.provide(ManagedPolicy.layerTest()),
        Layer.provideMerge(SqlitePersistence.layerMemory),
        Layer.provide(ServerSecretStore.layer),
        Layer.provide(ServerEnvironment.layerIdentity),
        Layer.provide(layerConfig),
      ),
    );
    const serverAuth = Context.get(auth, EnvironmentAuth.EnvironmentAuth);
    const sql = Context.get(auth, SqlClient.SqlClient);
    const reader = yield* serverAuth.issueSession({ scopes: ["orchestration:read"] });
    const pairing = yield* serverAuth.issuePairingCredential({ scopes: ["orchestration:read"] });
    const unknownCode = "unknown-pairing-code-0123456789";
    const routes = HttpApiBuilder.layer(AuthTestApi).pipe(
      Layer.provide(AuthHttp.layer),
      Layer.provide(AuthHttp.layerAuthenticatedAuth),
      Layer.provide(Layer.succeedContext(auth)),
      Layer.provideMerge(
        HttpPlatform.layer.pipe(
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
          Layer.provideMerge(Etag.layerWeak),
        ),
      ),
    );
    const exchange = (fields: Record<string, string>, headers?: Record<string, string>) =>
      new Request("http://127.0.0.1/oauth/token", {
        method: "POST",
        headers: { host: "127.0.0.1", ...headers },
        body: new URLSearchParams({
          grant_type: AuthTokenExchangeGrantType,
          subject_token_type: AuthEnvironmentBootstrapTokenType,
          requested_token_type: AuthAccessTokenType,
          ...fields,
        }),
      });

    const statuses = yield* Effect.acquireUseRelease(
      Effect.sync(() => HttpRouter.toWebHandler(routes, { disableLogger: true })),
      (environment) =>
        Effect.promise(async () => [
          (
            await environment.handler(
              postJson(
                "/api/auth/pairing-token",
                { scopes: ["orchestration:read"] },
                { authorization: `Bearer ${reader.token}` },
              ),
              requestContext,
            )
          ).status,
          (await environment.handler(exchange({ subject_token: unknownCode }), requestContext))
            .status,
          (
            await environment.handler(
              postJson("/api/auth/browser-session", { credential: unknownCode }),
              requestContext,
            )
          ).status,
          (
            await environment.handler(
              exchange({ subject_token: pairing.credential, scope: "terminal:operate" }),
              requestContext,
            )
          ).status,
          (
            await environment.handler(
              exchange({ subject_token: pairing.credential }, { dpop: "not-a-proof" }),
              requestContext,
            )
          ).status,
        ]),
      (environment) => Effect.promise(() => environment.dispose()),
    );

    expect(statuses).toEqual([403, 401, 401, 400, 401]);
    const { attempts } = yield* Context.get(
      auth,
      ConnectionAttemptLog.ConnectionAttemptLog,
    ).listRecent({});
    expect(
      attempts.map(({ route, outcome, status, detail, sessionId }) => ({
        route,
        outcome,
        status,
        detail,
        sessionId,
      })),
    ).toEqual([
      {
        route: "/oauth/token",
        outcome: "invalid_dpop_proof",
        status: 401,
        detail: "Invalid DPoP compact JWT.",
        sessionId: null,
      },
      {
        route: "/oauth/token",
        outcome: "scope_not_granted",
        status: 400,
        detail: null,
        sessionId: null,
      },
      {
        route: "/api/auth/browser-session",
        outcome: "unknown_pairing_code",
        status: 401,
        detail: "UnknownBootstrapCredentialError",
        sessionId: null,
      },
      {
        route: "/oauth/token",
        outcome: "unknown_pairing_code",
        status: 401,
        detail: "UnknownBootstrapCredentialError",
        sessionId: null,
      },
      {
        route: "/api/auth/pairing-token",
        outcome: "insufficient_scope",
        status: 403,
        detail: "access:write",
        sessionId: reader.sessionId,
      },
    ]);
    const tables = yield* sql<{ readonly name: string }>`
      SELECT name FROM sqlite_master WHERE type = 'table'
    `;
    for (const { name } of tables) {
      const rows = yield* sql.unsafe(`SELECT * FROM "${name}"`);
      expect(JSON.stringify(rows)).not.toContain(unknownCode);
    }
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.live("hands out only access the asking device has, and lets only a manager withdraw it", () =>
  Effect.gen(function* () {
    const requestContext = Context.make(
      SecureRandom.SecureRandom,
      yield* SecureRandom.SecureRandom,
    ).pipe(
      Context.add(
        ServerSecretStore.ServerSecretStore,
        ServerSecretStore.ServerSecretStore.of({
          get: () => Effect.succeedNone,
          set: () => Effect.void,
          create: () => Effect.void,
          getOrCreateRandom: () => Effect.die("Not used by these routes."),
          remove: () => Effect.void,
        }),
      ),
    );
    const auth = yield* Layer.build(layerEnvironmentAuth);
    const serverAuth = Context.get(auth, EnvironmentAuth.EnvironmentAuth);
    const manager = yield* serverAuth.issueSession({
      scopes: [AuthAccessWriteScope, "orchestration:read"],
    });
    const reader = yield* serverAuth.issueSession({ scopes: ["orchestration:read"] });
    const environment = yield* Effect.acquireRelease(
      Effect.sync(() =>
        HttpRouter.toWebHandler(
          HttpApiBuilder.layer(AuthTestApi).pipe(
            Layer.provide(AuthHttp.layer),
            Layer.provide(AuthHttp.layerAuthenticatedAuth),
            Layer.provide(Layer.succeedContext(auth)),
            Layer.provideMerge(
              HttpPlatform.layer.pipe(
                Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
                Layer.provideMerge(Etag.layerWeak),
              ),
            ),
          ),
          { disableLogger: true },
        ),
      ),
      (handler) => Effect.promise(() => handler.dispose()),
    );
    const send = (token: string, path: string, body: unknown) =>
      Effect.promise(async () => {
        const response = await environment.handler(
          postJson(path, body, { authorization: `Bearer ${token}` }),
          requestContext,
        );
        return [response.status, await response.json()] as const;
      });

    const beyond = yield* send(manager.token, "/api/auth/pairing-token", {
      scopes: ["orchestration:read", "terminal:operate"],
    });
    expect(beyond).toMatchObject([403, { requiredPermission: "terminal:operate" }]);
    expect(yield* serverAuth.listPairingLinks()).toEqual([]);

    const [status] = yield* send(manager.token, "/api/auth/pairing-token", {
      scopes: ["orchestration:read"],
    });
    expect(status).toBe(200);
    const [link] = yield* serverAuth.listPairingLinks();
    const withdraw = { id: link!.id };
    expect(yield* send(reader.token, "/api/auth/pairing-links/revoke", withdraw)).toMatchObject([
      403,
      { requiredPermission: AuthAccessWriteScope },
    ]);
    expect(yield* serverAuth.listPairingLinks()).toHaveLength(1);
    expect(yield* send(manager.token, "/api/auth/pairing-links/revoke", withdraw)).toEqual([
      200,
      { revoked: true },
    ]);
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect("holds off repeated failed sign-ins with 429 while a valid session still passes", () =>
  Effect.gen(function* () {
    const random = yield* SecureRandom.SecureRandom;
    const unusedSecretStore = ServerSecretStore.ServerSecretStore.of({
      get: () => Effect.succeedNone,
      set: () => Effect.void,
      create: () => Effect.void,
      getOrCreateRandom: () => Effect.die("Not used by these routes."),
      remove: () => Effect.void,
    });
    // The routes read the test's frozen clock, so the backoff cannot lapse mid-test.
    const requestContext = Context.make(SecureRandom.SecureRandom, random).pipe(
      Context.add(ServerSecretStore.ServerSecretStore, unusedSecretStore),
      Context.add(Clock.Clock, yield* Clock.Clock),
    );
    const auth = yield* Layer.build(
      EnvironmentAuth.layer.pipe(
        Layer.provide(ManagedPolicy.layerTest()),
        Layer.provideMerge(SqlitePersistence.layerMemory),
        Layer.provide(ServerSecretStore.layer),
        Layer.provide(ServerEnvironment.layerIdentity),
        Layer.provide(layerConfig),
      ),
    );
    const serverAuth = Context.get(auth, EnvironmentAuth.EnvironmentAuth);
    const reader = yield* serverAuth.issueSession({ scopes: ["orchestration:read"] });
    const pairing = yield* serverAuth.issuePairingCredential({ scopes: ["orchestration:read"] });
    const routes = HttpApiBuilder.layer(AuthTestApi).pipe(
      Layer.provide(AuthHttp.layer),
      Layer.provide(AuthHttp.layerAuthenticatedAuth),
      Layer.provide(Layer.succeedContext(auth)),
      Layer.provideMerge(
        HttpPlatform.layer.pipe(
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
          Layer.provideMerge(Etag.layerWeak),
        ),
      ),
    );
    const wrongCode = () => postJson("/api/auth/browser-session", { credential: "wrong-code" });
    const ticket = (token: string) =>
      postJson("/api/auth/websocket-ticket", {}, { authorization: `Bearer ${token}` });

    const environment = yield* Effect.acquireRelease(
      Effect.sync(() => HttpRouter.toWebHandler(routes, { disableLogger: true })),
      (handler) => Effect.promise(() => handler.dispose()),
    );
    const send = (request: Request) =>
      Effect.promise(() => environment.handler(request, requestContext));
    const validCode = () =>
      postJson("/api/auth/browser-session", { credential: pairing.credential });

    const failures: Array<number> = [];
    for (let i = 0; i < 5; i++) failures.push((yield* send(wrongCode())).status);
    expect(failures).toEqual([401, 401, 401, 401, 401]);

    const refused = yield* send(wrongCode());
    expect(refused.status).toBe(429);
    expect(refused.headers.get("retry-after")).toBe("1");
    expect(yield* Effect.promise(() => refused.json())).toMatchObject({
      _tag: "EnvironmentTooManyAttemptsError",
      code: "too_many_attempts",
      retryAfterSeconds: 1,
    });
    expect((yield* send(validCode())).status).toBe(429);
    expect((yield* send(ticket(reader.token))).status).toBe(200);
    const currentClientTicket = postJson(
      `/api/auth/websocket-ticket/rpc?${CLIENT_WIRE_REVISION_QUERY_PARAM}=${CLIENT_WIRE_REVISION}`,
      {},
      { authorization: `Bearer ${reader.token}` },
    );
    expect((yield* send(currentClientTicket)).status).toBe(200);
    expect((yield* send(ticket("not-a-session"))).status).toBe(429);

    // The refused code was never checked, so it still pairs once the wait is over.
    yield* TestClock.adjust(Duration.seconds(1));
    expect((yield* send(validCode())).status).toBe(200);

    const { attempts } = yield* Context.get(
      auth,
      ConnectionAttemptLog.ConnectionAttemptLog,
    ).listRecent({});
    expect(
      attempts.filter((attempt) => attempt.outcome === "backoff").map((attempt) => attempt.status),
    ).toEqual([429, 429, 429]);
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.live("caps a body until its request signs in, answering 413 before the credential is read", () =>
  Effect.gen(function* () {
    const auth = yield* Layer.build(
      EnvironmentAuth.layer.pipe(
        Layer.provide(ManagedPolicy.layerTest()),
        Layer.provideMerge(SqlitePersistence.layerMemory),
        Layer.provideMerge(ServerSecretStore.layer),
        Layer.provide(ServerEnvironment.layerIdentity),
        Layer.provide(layerConfig),
      ),
    );
    const writer = yield* Context.get(auth, EnvironmentAuth.EnvironmentAuth).issueSession({
      scopes: [AuthAccessWriteScope, "orchestration:read"],
    });
    const routes = HttpApiBuilder.layer(AuthTestApi).pipe(
      Layer.provide(AuthHttp.layer),
      Layer.provide(AuthHttp.layerAuthenticatedAuth),
      Layer.provide(Layer.succeedContext(auth)),
    );
    const server = yield* Layer.build(
      HttpRouter.serve(Layer.merge(routes, ServerHttp.layerRequestBodyLimit), {
        disableListenLog: true,
        disableLogger: true,
      }).pipe(
        Layer.provideMerge(NodeHttpServer.layerTest),
        Layer.provide(Layer.succeedContext(auth)),
      ),
    );
    const client = Context.get(server, HttpClient.HttpClient);
    // Chunked bodies carry no length, so the cap has to hold while the body streams in.
    const paddedJson = (value: unknown) =>
      HttpBody.stream(
        Stream.make(
          new TextEncoder().encode(
            `${JSON.stringify(value)}${" ".repeat(ServerHttp.UNAUTHENTICATED_MAX_BODY_BYTES)}`,
          ),
        ),
        "application/json",
      );

    // A sign-in body past the cap that never finishes: only a refusal mid-body can arrive.
    const { port } = new URL(
      HttpServer.formatAddress(Context.get(server, HttpServer.HttpServer).address),
    );
    const overCap = ServerHttp.UNAUTHENTICATED_MAX_BODY_BYTES + 1;
    const signInStatus = yield* Effect.promise(
      () =>
        new Promise<string>((resolve, reject) => {
          const socket = NodeNet.connect(Number(port), "127.0.0.1", () => {
            socket.write(
              "POST /api/auth/browser-session HTTP/1.1\r\nHost: 127.0.0.1\r\n" +
                "Content-Type: application/json\r\nTransfer-Encoding: chunked\r\n\r\n",
            );
            socket.write(`${overCap.toString(16)}\r\n${" ".repeat(overCap)}\r\n`);
          });
          socket.once("data", (data) => {
            resolve(String(data).split("\r\n", 1)[0] ?? "");
            socket.destroy();
          });
          socket.once("error", reject);
        }),
    );
    expect(signInStatus).toBe("HTTP/1.1 413 Payload Too Large");
    const signedIn = yield* client.execute(
      HttpClientRequest.post("/api/auth/pairing-token", {
        headers: { authorization: `Bearer ${writer.token}` },
        body: paddedJson({ scopes: ["orchestration:read"] }),
      }),
    );
    expect(signedIn.status).toBe(200);

    const attempts = Context.get(auth, ConnectionAttemptLog.ConnectionAttemptLog);
    yield* attempts.drain;
    expect(
      (yield* attempts.listRecent({})).attempts.map(({ route, outcome }) => [route, outcome]),
    ).toEqual([]);
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect(
  "answers rejected session probes past the remote ceiling with 429, never a valid one",
  () =>
    Effect.gen(function* () {
      const random = yield* SecureRandom.SecureRandom;
      const unusedSecretStore = ServerSecretStore.ServerSecretStore.of({
        get: () => Effect.succeedNone,
        set: () => Effect.void,
        create: () => Effect.void,
        getOrCreateRandom: () => Effect.die("Not used by these routes."),
        remove: () => Effect.void,
      });
      // The routes read the test's frozen clock, so the ceiling's window cannot lapse mid-test.
      const requestContext = Context.make(SecureRandom.SecureRandom, random).pipe(
        Context.add(ServerSecretStore.ServerSecretStore, unusedSecretStore),
        Context.add(Clock.Clock, yield* Clock.Clock),
      );
      const auth = yield* Layer.build(
        EnvironmentAuth.layer.pipe(
          Layer.provide(ManagedPolicy.layerTest()),
          Layer.provideMerge(SqlitePersistence.layerMemory),
          Layer.provide(ServerSecretStore.layer),
          Layer.provide(ServerEnvironment.layerIdentity),
          Layer.provide(layerConfig),
        ),
      );
      const serverAuth = Context.get(auth, EnvironmentAuth.EnvironmentAuth);
      const reader = yield* serverAuth.issueSession({ scopes: ["orchestration:read"] });
      const pairing = yield* serverAuth.issuePairingCredential({ scopes: ["orchestration:read"] });
      const routes = HttpApiBuilder.layer(AuthTestApi).pipe(
        Layer.provide(AuthHttp.layer),
        Layer.provide(AuthHttp.layerAuthenticatedAuth),
        Layer.provide(Layer.succeedContext(auth)),
        Layer.provideMerge(
          HttpPlatform.layer.pipe(
            Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
            Layer.provideMerge(Etag.layerWeak),
          ),
        ),
      );
      const environment = yield* Effect.acquireRelease(
        Effect.sync(() => HttpRouter.toWebHandler(routes, { disableLogger: true })),
        (handler) => Effect.promise(() => handler.dispose()),
      );
      const probe = (headers: Record<string, string> = {}) =>
        Effect.promise(() =>
          environment.handler(
            new Request("http://127.0.0.1/api/auth/session", { headers }),
            requestContext,
          ),
        );
      const forged = { authorization: "Bearer not-a-session" };

      const signedOut: Array<number> = [];
      for (let i = 0; i < AuthAttemptBackoff.REMOTE_FAILURES_BEFORE_CEILING; i++) {
        signedOut.push((yield* probe(forged)).status);
      }
      expect(new Set(signedOut)).toEqual(new Set([200]));
      const refused = yield* probe(forged);
      expect(refused.status).toBe(429);
      expect(refused.headers.get("retry-after")).toBe("60");

      const anonymous = yield* probe();
      expect(anonymous.status).toBe(200);
      expect(yield* Effect.promise(() => anonymous.json())).toMatchObject({ authenticated: false });
      const signedIn = yield* probe({ authorization: `Bearer ${reader.token}` });
      expect(yield* Effect.promise(() => signedIn.json())).toMatchObject({ authenticated: true });
      // The probes counted toward the shared ceiling only, so this address may still pair.
      const paired = yield* Effect.promise(() =>
        environment.handler(
          postJson("/api/auth/browser-session", { credential: pairing.credential }),
          requestContext,
        ),
      );
      expect(paired.status).toBe(200);
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);
