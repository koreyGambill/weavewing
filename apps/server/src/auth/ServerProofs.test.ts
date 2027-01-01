import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AuthServerProofResult,
  AuthServerProofTokenResult,
  AuthStandardClientScopes,
  CLIENT_CAPABILITIES_QUERY_PARAM,
  EnvironmentAuthenticatedAuth,
  EnvironmentHttpApi,
  EnvironmentId,
  SERVER_PROOF_REASONS_CAPABILITY,
} from "@weave/contracts";
import {
  makeServerProofAsk,
  makeServerProofUse,
  readSignInToken,
  serverProofBody,
  SERVER_PROOF_VERSION,
  verifyServerProof,
  verifyServerProofGrant,
} from "@weave/shared/serverProof";
import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ServerHttp from "../http.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as DeviceHubProxy from "../device/DeviceHubProxy.ts";
import * as DeviceService from "../device/DeviceService.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ServerBrowser from "../preview/ServerBrowser.ts";
import * as ServerBrowserStream from "../preview/ServerBrowserStream.ts";
import * as EnvironmentAuth from "./EnvironmentAuth.ts";
import { REMOTE_FAILURES_BEFORE_CEILING } from "./AuthAttemptBackoff.ts";
import * as ConnectionAttemptLog from "./ConnectionAttemptLog.ts";
import * as AuthHttp from "./http.ts";
import {
  ANSWER_LIFETIME_MS,
  QUESTION_WINDOW_MS,
  QUESTIONS_PER_SIGN_IN,
  REFUSALS_PER_WINDOW,
} from "./ServerProofs.ts";
import * as ServerSecretStore from "./ServerSecretStore.ts";
import * as SessionStore from "./SessionStore.ts";

const ENVIRONMENT_ID = EnvironmentId.make("test-environment");
const bytes = (text: string) => serverProofBody(new TextEncoder().encode(text));
const CLIENT_NONCE = "A".repeat(43);
/** What a client that sends proofs adds to its requests. */
const RPC_SOCKET = { purpose: "socket", socket: "rpc", method: "GET", target: "/ws" } as const;
const DECLARED = `?${CLIENT_CAPABILITIES_QUERY_PARAM}=${SERVER_PROOF_REASONS_CAPABILITY}`;

class AuthTestApi extends HttpApi.make("environment").add(EnvironmentHttpApi.groups.auth) {}

/** A question by the holder of `token`, as the client keeps it and as it is sent. */
const questionAbout = (token: string) => {
  const asked = {
    ...readSignInToken(token)!,
    environmentId: ENVIRONMENT_ID,
    clientNonce: CLIENT_NONCE,
    offeredVersions: [SERVER_PROOF_VERSION],
  };
  return {
    asked,
    body: {
      versions: asked.offeredVersions,
      session: asked.description,
      clientNonce: asked.clientNonce,
      check: makeServerProofAsk(asked),
    },
  };
};

/** One server with its real routes; each call has its own database and signing key. */
const startServer = Effect.fn(function* (routes: Layer.Layer<never, never, never> = Layer.empty) {
  const auth = yield* Layer.build(
    EnvironmentAuth.layer.pipe(
      Layer.provide(ManagedPolicy.layerTest()),
      Layer.provideMerge(SqlitePersistence.layerMemory),
      Layer.provideMerge(ServerSecretStore.layer),
      Layer.provide(
        Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
          getEnvironmentId: Effect.succeed(ENVIRONMENT_ID),
        }),
      ),
      Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "weave-server-proof-" })),
    ),
  );
  const server = yield* Layer.build(
    HttpRouter.serve(
      Layer.mergeAll(
        HttpApiBuilder.layer(AuthTestApi).pipe(
          Layer.provide(AuthHttp.layer),
          Layer.provide(AuthHttp.layerAuthenticatedAuth),
          Layer.provide(Layer.succeedContext(auth)),
        ),
        ServerHttp.layerRequestBodyLimit,
        routes.pipe(Layer.provide(Layer.succeedContext(auth)), Layer.provide(NodeServices.layer)),
      ),
      { disableListenLog: true, disableLogger: true },
    ).pipe(Layer.provideMerge(NodeHttpServer.layerTest), Layer.provide(Layer.succeedContext(auth))),
  );
  const client = Context.get(server, HttpClient.HttpClient);
  const post = (body: unknown, headers: Record<string, string> = {}) =>
    client.execute(
      HttpClientRequest.post("/api/auth/server-proof", { headers }).pipe(
        HttpClientRequest.bodyJsonUnsafe(body),
      ),
    );
  /** What the holder of `token` reads from the server's answer about it. */
  const stateOf = (token: string) =>
    Effect.gen(function* () {
      const { asked, body } = questionAbout(token);
      const answer = yield* post(body).pipe(
        Effect.flatMap(HttpClientResponse.filterStatusOk),
        Effect.flatMap(HttpClientResponse.schemaBodyJson(AuthServerProofResult)),
      );
      return verifyServerProof({ ...asked, ...answer });
    });
  /** The status an ordinary request with this sign-in gets from `address`. */
  const signInFrom = (address: string, token: string) =>
    client
      .execute(
        HttpClientRequest.post("/api/auth/websocket-ticket", {
          headers: { "x-forwarded-for": address, authorization: `Bearer ${token}` },
        }),
      )
      .pipe(Effect.map(({ status }) => status));
  const auths = Context.get(auth, EnvironmentAuth.EnvironmentAuth);
  /** Asks about `token` and returns the answer, ready to be used. */
  const askAbout = (token: string) =>
    Effect.gen(function* () {
      const { asked, body } = questionAbout(token);
      const answer = yield* post(body).pipe(
        Effect.flatMap(HttpClientResponse.schemaBodyJson(AuthServerProofResult)),
      );
      return { ...asked, ...answer };
    });
  /** What the server says to a request, as its status and reason. */
  const send = (
    method: "GET" | "POST",
    target: string,
    authorization: string,
    body?: string,
    headers: Record<string, string> = {},
  ) =>
    client
      .execute(
        HttpClientRequest.make(method)(target, { headers: { ...headers, authorization } }).pipe(
          body === undefined
            ? (request) => request
            : HttpClientRequest.bodyText(body, "application/json"),
        ),
      )
      .pipe(
        Effect.flatMap((response) =>
          Effect.map(response.text, (text) => [
            response.status,
            (JSON.parse(text === "" ? "{}" : text) as { readonly reason?: string }).reason,
          ]),
        ),
      );
  const tokenFor = (token: string) =>
    Effect.gen(function* () {
      const answer = yield* askAbout(token);
      const granted = yield* client
        .execute(
          HttpClientRequest.post("/api/auth/server-proof/token").pipe(
            HttpClientRequest.bodyJsonUnsafe({
              proof: makeServerProofUse(answer, { purpose: "token" }),
            }),
          ),
        )
        .pipe(
          Effect.flatMap(HttpClientResponse.filterStatusOk),
          Effect.flatMap(HttpClientResponse.schemaBodyJson(AuthServerProofTokenResult)),
        );
      expect(verifyServerProofGrant(answer, granted)).toBe(true);
      return granted;
    });
  /** Opens a socket the way the routes do, and returns its session or why not. */
  const openSocket = (proof: string, use: "rpc" | "media" = "rpc", path = "/ws", method = "GET") =>
    auths
      .authenticateWebSocketUpgrade(
        HttpServerRequest.fromWeb(
          new Request(`http://127.0.0.1${path}?wsProof=${encodeURIComponent(proof)}`, { method }),
        ),
        use,
      )
      .pipe(
        Effect.map(({ sessionId }) => sessionId as string),
        Effect.catchIf(EnvironmentAuth.isServerAuthCredentialError, (error) =>
          Effect.succeed(EnvironmentAuth.serverAuthCredentialReason(error) as string),
        ),
      );
  /** Every endpoint of the whole API that this credential opens, as the routes check it. */
  const opens = (authorization: string) =>
    Effect.gen(function* () {
      // Typed for one endpoint at a time, whose route provides more than this check reads.
      const authenticated = (yield* EnvironmentAuthenticatedAuth) as unknown as (
        effect: Effect.Effect<HttpServerResponse.HttpServerResponse>,
        options: { readonly group: unknown; readonly endpoint: unknown },
      ) => Effect.Effect<
        HttpServerResponse.HttpServerResponse,
        Error,
        HttpServerRequest.HttpServerRequest
      >;
      const opened: Array<string> = [];
      for (const group of Object.values(EnvironmentHttpApi.groups)) {
        for (const endpoint of Object.values(group.endpoints)) {
          const answer = yield* authenticated(Effect.succeed(HttpServerResponse.empty()), {
            group,
            endpoint,
          }).pipe(
            Effect.provideService(
              HttpServerRequest.HttpServerRequest,
              HttpServerRequest.fromWeb(
                new Request("http://127.0.0.1/", { headers: { authorization } }),
              ),
            ),
            Effect.option,
          );
          if (Option.isSome(answer)) opened.push(`${group.identifier}.${endpoint.identifier}`);
        }
      }
      return opened;
    }).pipe(
      Effect.provide(
        AuthHttp.layerAuthenticatedAuth.pipe(Layer.provide(Layer.succeedContext(auth))),
      ),
    );
  /** The status of a POST whose answer may have no body. */
  const status = (
    target: string,
    authorization: string,
    body: string,
    headers: Record<string, string>,
  ) =>
    client
      .execute(
        HttpClientRequest.post(target, { headers: { ...headers, authorization } }).pipe(
          HttpClientRequest.bodyText(body, "application/json"),
        ),
      )
      .pipe(Effect.map((response) => response.status));
  const sendBytes = (target: string, authorization: string, body: Uint8Array, type: string) =>
    client
      .execute(
        HttpClientRequest.post(target, { headers: { authorization } }).pipe(
          HttpClientRequest.bodyUint8Array(body, type),
        ),
      )
      .pipe(Effect.map((response) => response.status));
  return {
    post,
    sendBytes,
    opens,
    status,
    askAbout,
    send,
    tokenFor,
    openSocket,
    /** Whose request it is where the three-minute token is allowed, or why it is refused. */
    webAccess: (accessToken: string) =>
      auths
        .authenticateHttpRequest(
          HttpServerRequest.fromWeb(
            new Request("http://127.0.0.1/api/projects", {
              headers: { authorization: `WeaveAccess ${accessToken}` },
            }),
          ),
          { webAccess: true },
        )
        .pipe(
          Effect.map(({ sessionId }) => sessionId as string),
          Effect.catchIf(EnvironmentAuth.isServerAuthCredentialError, (error) =>
            Effect.succeed(EnvironmentAuth.serverAuthCredentialReason(error) as string),
          ),
        ),
    signInFrom,
    stateOf,
    /** What the owner's log of refused attempts says, newest first. */
    refusedAttempts: Context.get(auth, ConnectionAttemptLog.ConnectionAttemptLog)
      .listRecent({})
      .pipe(Effect.map(({ attempts }) => attempts.map(({ outcome }) => outcome))),
    sessions: Context.get(auth, SessionStore.SessionStore),
    sql: Context.get(auth, SqlClient.SqlClient),
  };
});

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("ServerProofs", (it) => {
  it.effect("proves itself to a sign-in it issued and says what became of it", () =>
    Effect.gen(function* () {
      const { sessions, stateOf } = yield* startServer();
      const issued = yield* sessions.issue({
        method: "bearer-access-token",
        ttl: Duration.hours(1),
      });
      const removed = yield* sessions.issue({ method: "bearer-access-token" });
      yield* sessions.revoke(removed.sessionId);

      expect(yield* stateOf(issued.token)).toBe("active");
      expect(yield* stateOf(removed.token)).toBe("revoked");
      yield* TestClock.adjust(Duration.hours(2));
      expect(yield* stateOf(issued.token)).toBe("expired");
    }).pipe(Effect.scoped),
  );

  it.effect("changes nothing by answering, also about a session it no longer has", () =>
    Effect.gen(function* () {
      const { sessions, sql, stateOf } = yield* startServer();
      const issued = yield* sessions.issue({ method: "bearer-access-token", extendsOnUse: true });
      const forgotten = yield* sessions.issue({ method: "bearer-access-token" });
      yield* sql`DELETE FROM auth_sessions WHERE session_id = ${forgotten.sessionId}`;
      const rows = sql`SELECT * FROM auth_sessions`;
      const before = yield* rows;
      yield* TestClock.adjust(Duration.days(5));
      expect(yield* stateOf(issued.token)).toBe("active");
      expect(yield* stateOf(forgotten.token)).toBe("unknown");
      expect(yield* rows).toEqual(before);
    }).pipe(Effect.scoped),
  );

  it.effect("refuses every other question alike, without looking a session up", () =>
    Effect.gen(function* () {
      const { post, sessions, sql } = yield* startServer();
      const other = yield* startServer();
      const issue = (method: "bearer-access-token" | "browser-session-cookie") =>
        sessions.issue({ method });
      const issued = yield* issue("bearer-access-token");
      const browser = yield* issue("browser-session-cookie");
      const ticket = yield* sessions.issueWebSocketToken(issued.sessionId);
      const bound = yield* sessions.issue({
        method: "bearer-access-token",
        proofKeyThumbprint: "device-key",
      });
      const foreign = yield* other.sessions.issue({ method: "bearer-access-token" });
      const { body } = questionAbout(issued.token);
      // A lookup would now fail, and the answer would be a server error instead.
      yield* sql`DROP TABLE auth_sessions`;
      const questions = {
        "without the sign-in": { ...body, check: "A".repeat(43) },
        "about another server's sign-in": questionAbout(foreign.token).body,
        "about a cookie": questionAbout(browser.token).body,
        "about a socket ticket": questionAbout(ticket.token).body,
        "about a sign-in bound to a device": questionAbout(bound.token).body,
        "with an unknown version": { ...body, versions: [99] },
        "that was altered": { ...body, clientNonce: "B".repeat(43) },
        "about a short cookie": { ...body, session: `browser-session:v1:${browser.sessionId}` },
        "that is too long": { ...body, session: "A".repeat(4_097) },
      };
      const answers = yield* Effect.forEach(Object.entries(questions), ([name, question]) =>
        post(question).pipe(
          Effect.flatMap((response) =>
            Effect.map(response.text, (text) => [
              name,
              response.status,
              text.replace(/"traceId":"[^"]*"/, "trace"),
            ]),
          ),
        ),
      );
      const refusal = answers[0]!.slice(1);
      expect(refusal[0]).toBe(400);
      expect(answers).toEqual(Object.keys(questions).map((name) => [name, ...refusal]));
    }).pipe(Effect.scoped),
  );

  it.effect("holds off an address that asks too often, without holding off its sign-in", () =>
    Effect.gen(function* () {
      const { post, sessions, signInFrom } = yield* startServer();
      const issued = yield* sessions.issue({ method: "bearer-access-token" });
      const { body } = questionAbout(issued.token);
      const from = (address: string, question: unknown = body) =>
        Effect.map(post(question, { "x-forwarded-for": address }), ({ status }) => status);

      const wrong = { ...body, check: "A".repeat(43) };
      for (let asked = 0; asked < REFUSALS_PER_WINDOW; asked++) yield* from("203.0.113.1", wrong);
      expect(yield* from("203.0.113.1", wrong)).toBe(429);
      expect(yield* from("203.0.113.2", wrong)).toBe(400);
      // The sign-in's holder is behind the same address and is still answered.
      expect(yield* from("203.0.113.1")).toBe(200);
      for (let asked = 1; asked < QUESTIONS_PER_SIGN_IN; asked++) yield* from("203.0.113.3");
      expect(yield* from("203.0.113.4")).toBe(429);
      // A rejected sign-in from there is still answered as one, not with a wait.
      expect(yield* signInFrom("203.0.113.1", issued.token)).toBe(200);
      expect(yield* signInFrom("203.0.113.1", "wrong")).toBe(401);

      yield* TestClock.adjust(QUESTION_WINDOW_MS);
      expect(yield* from("203.0.113.1")).toBe(200);
    }).pipe(Effect.scoped),
  );

  const paired = {
    method: "bearer-access-token",
    subject: "one-time-token",
    scopes: AuthStandardClientScopes,
    extendsOnUse: true,
  } as const;

  it.effect("opens each kind of socket once for each answer, and only in time", () =>
    Effect.gen(function* () {
      const { sessions, askAbout, openSocket } = yield* startServer();
      const { sessionId, token } = yield* sessions.issue(paired);
      const answer = yield* askAbout(token);
      const rpc = makeServerProofUse(answer, RPC_SOCKET);
      expect(yield* openSocket(rpc, "media")).toBe("invalid_credential");
      expect(yield* openSocket(rpc)).toBe(sessionId);
      expect(yield* openSocket(rpc)).toBe("stale_proof");
      // The same answer still works for its other purpose.
      const late = makeServerProofUse(yield* askAbout(token), RPC_SOCKET);
      yield* TestClock.adjust(ANSWER_LIFETIME_MS);
      expect(yield* openSocket(late)).toBe("stale_proof");
    }).pipe(Effect.scoped),
  );

  it.effect("ends a sign-in by proof with its session, and extends a session that is used", () =>
    Effect.gen(function* () {
      const { sessions, askAbout, openSocket } = yield* startServer();
      const { sessionId, token } = yield* sessions.issue(paired);
      const open = Effect.gen(function* () {
        const answer = yield* askAbout(token);
        return yield* openSocket(makeServerProofUse(answer, RPC_SOCKET));
      });
      yield* TestClock.adjust(Duration.days(20));
      expect(yield* open).toBe(sessionId);
      yield* TestClock.adjust(Duration.days(20));
      expect(yield* open).toBe(sessionId);
      yield* sessions.revoke(sessionId);
      expect(yield* open).toBe("revoked_credential");
    }).pipe(Effect.scoped),
  );

  it.effect("grants a token that opens no socket, no ticket and no access management", () =>
    Effect.gen(function* () {
      const { sessions, tokenFor, send, openSocket, refusedAttempts } = yield* startServer();
      const { token } = yield* sessions.issue(paired);
      const { accessToken, expiresInSeconds } = yield* tokenFor(token);
      expect(expiresInSeconds).toBe(180);
      for (const [target, body] of [
        ["/api/auth/websocket-ticket/rpc", undefined],
        ["/api/auth/websocket-ticket/media", undefined],
        ["/api/auth/pairing-token", "{}"],
        ["/api/auth/clients/revoke-others", undefined],
      ] as const) {
        expect(yield* send("POST", target + DECLARED, `WeaveAccess ${accessToken}`, body)).toEqual([
          401,
          "proof_required",
        ]);
      }
      // The app learns this way which requests to prove, so it is no attempt the owner should see.
      expect(yield* refusedAttempts).toEqual([]);
      expect((yield* send("POST", "/api/auth/pairing-token", "Bearer wrong", "{}"))[0]).toBe(401);
      expect(yield* refusedAttempts).toEqual(["invalid_credential"]);
      // Nor does it pass as the kinds of credential that came before it.
      expect(
        yield* send("POST", "/api/auth/websocket-ticket/rpc", `Bearer ${accessToken}`),
      ).toEqual([401, "invalid_credential"]);
      expect(yield* openSocket(accessToken)).toBe("invalid_credential");
    }).pipe(Effect.scoped),
  );

  // A new entry here has to answer: can the caller make it write, or run a prompt or a command?
  it.effect("opens exactly these endpoints with the three-minute token", () =>
    Effect.gen(function* () {
      const { sessions, tokenFor, opens } = yield* startServer();
      const { token } = yield* sessions.issue(paired);
      const { accessToken } = yield* tokenFor(token);
      expect((yield* opens(`WeaveAccess ${accessToken}`)).toSorted()).toEqual([
        "orchestration.shellSnapshot",
        "orchestration.threadBoundedSnapshot",
        "orchestration.threadHistoryPage",
        "orchestration.threadSnapshot",
        "orchestration.threadTranscript",
        "projects.snapshot",
        "voice.status",
        "voice.transcribe",
        "voice.transcribeCloud",
      ]);
      expect(yield* opens(`Bearer ${token}`)).toEqual(
        expect.arrayContaining(["voice.postProcess", "pullRequests.diff", "projects.mutate"]),
      );
    }).pipe(Effect.scoped),
  );

  it.effect("takes no connection ticket as the token for web requests", () =>
    Effect.gen(function* () {
      const { sessions, tokenFor, webAccess } = yield* startServer();
      const { sessionId, token } = yield* sessions.issue(paired);
      for (const audience of ["rpc", "media", undefined] as const) {
        const ticket = yield* sessions.issueWebSocketToken(
          sessionId,
          audience === undefined ? {} : { audience },
        );
        expect(yield* webAccess(ticket.token)).toBe("invalid_credential");
      }
      expect(yield* webAccess((yield* tokenFor(token)).accessToken)).toBe(sessionId);
    }).pipe(Effect.scoped),
  );

  it.effect("takes a media proof only on the route and query it was made for", () =>
    Effect.gen(function* () {
      const { sessions, askAbout, openSocket } = yield* startServer();
      const { sessionId, token } = yield* sessions.issue(paired);
      const proof = makeServerProofUse(yield* askAbout(token), {
        purpose: "socket",
        socket: "media",
        method: "GET",
        target: "/api/voice/stream",
      });
      expect(yield* openSocket(proof, "media", "/api/device-hub/phone/ws")).toBe(
        "invalid_credential",
      );
      expect(yield* openSocket(proof, "media", "/api/voice/stream")).toBe(sessionId);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "takes a proven body of any size a sign-in may send, and never more than was proven",
    () =>
      Effect.gen(function* () {
        const { sessions, askAbout, status } = yield* startServer();
        const { token } = yield* sessions.issue(paired);
        const target = `/api/auth/pairing-token${DECLARED}`;
        const from = { "x-forwarded-for": "203.0.113.9" };
        const padded = (length: number) => `{"scopes":["orchestration:read"]}${" ".repeat(length)}`;
        const prove = (body: string) =>
          Effect.map(askAbout(token), (answer) => {
            const use = { purpose: "request", method: "POST", target, body: bytes(body) } as const;
            return `WeaveProof ${makeServerProofUse(answer, use)}`;
          });
        const large = padded(3 * ServerHttp.UNAUTHENTICATED_MAX_BODY_BYTES);
        expect(yield* status(target, yield* prove(large), large, from)).toBe(200);
        for (let sent = 0; sent < 10; sent++) {
          expect(yield* status(target, yield* prove(padded(1)), large, from)).toBe(413);
          // As long as the proven one, but another.
          const other = `${padded(0)}\n`;
          expect(yield* status(target, yield* prove(padded(1)), other, from)).toBe(401);
        }
        // Its holder is not held off for what became of the bodies on the way.
        expect(yield* status(target, "Bearer wrong", "{}", from)).toBe(401);
      }).pipe(Effect.scoped),
  );

  it.effect("takes a proof in an address only for GET", () =>
    Effect.gen(function* () {
      const { sessions, askAbout, openSocket } = yield* startServer();
      const { token } = yield* sessions.issue(paired);
      const proof = makeServerProofUse(yield* askAbout(token), {
        purpose: "socket",
        socket: "media",
        method: "POST",
        target: "/api/preview-stream/upload",
      });
      expect(yield* openSocket(proof, "media", "/api/preview-stream/upload", "POST")).toBe(
        "proof_required",
      );
    }).pipe(Effect.scoped),
  );

  it.effect("hands uploads and device commands on whole when a proof opened them", () =>
    Effect.gen(function* () {
      const uploaded: Array<number> = [];
      const forwarded: Array<string> = [];
      const services = Layer.mergeAll(
        Layer.mock(ServerBrowser.ServerBrowser)({
          answerFileChooser: ({ files }) =>
            Effect.sync(() => {
              uploaded.push(...files.map(({ buffer }) => buffer.length));
              return true;
            }),
        }),
        Layer.mock(DeviceService.DeviceService)({
          currentReadiness: () =>
            Effect.succeed({ hostId: "local", hub: { origin: "http://hub.test" } } as never),
        }),
        Layer.succeed(
          HttpClient.HttpClient,
          HttpClient.make((request) =>
            Effect.sync(() => {
              forwarded.push(
                request.body._tag === "Uint8Array"
                  ? new TextDecoder().decode(request.body.body)
                  : request.body._tag,
              );
              return HttpClientResponse.fromWeb(request, new Response("{}"));
            }),
          ),
        ),
      );
      const { sessions, askAbout, sendBytes } = yield* startServer(
        Layer.merge(ServerBrowserStream.routeLayer, DeviceHubProxy.layer).pipe(
          HttpRouter.provideRequest(services),
          Layer.provide(services),
          // `startServer` provides the router, the platform and the sign-in services.
        ) as unknown as Layer.Layer<never>,
      );
      const { token } = yield* sessions.issue(paired);
      const send = Effect.fn(function* (target: string, content: Uint8Array, type: string) {
        const use = {
          purpose: "request",
          method: "POST",
          target,
          body: serverProofBody(content),
        } as const;
        const proof = makeServerProofUse(yield* askAbout(token), use);
        return yield* sendBytes(target, `WeaveProof ${proof}`, content, type);
      });
      for (const size of [5, 3 * 1024 * 1024]) {
        const form = new FormData();
        form.append("file", new File([new Uint8Array(size)], "picture.png"));
        const encoded = new Response(form);
        const content = new Uint8Array(yield* Effect.promise(() => encoded.arrayBuffer()));
        const type = encoded.headers.get("content-type")!;
        expect(
          yield* send("/api/preview-stream/upload?threadId=t&tabId=b&chooser=c", content, type),
        ).toBe(204);
      }
      expect(uploaded).toEqual([5, 3 * 1024 * 1024]);
      const fold = '{"folded":true}';
      expect(
        yield* send(
          "/api/device-hub/vendor/serve-emu/api/fold",
          new TextEncoder().encode(fold),
          "application/json",
        ),
      ).toBe(200);
      expect(forwarded).toEqual([fold]);
    }).pipe(Effect.scoped),
  );

  it.effect("refuses a proof of another version", () =>
    Effect.gen(function* () {
      const { sessions, askAbout, openSocket } = yield* startServer();
      const { token } = yield* sessions.issue(paired);
      const answer = { ...(yield* askAbout(token)), version: SERVER_PROOF_VERSION + 1 };
      expect(yield* openSocket(makeServerProofUse(answer, RPC_SOCKET))).toBe("invalid_credential");
    }).pipe(Effect.scoped),
  );

  it.effect("counts late proofs and ended tokens nowhere, also where the app asks who it is", () =>
    Effect.gen(function* () {
      const { sessions, askAbout, tokenFor, send, status } = yield* startServer();
      const { token } = yield* sessions.issue(paired);
      const target = `/api/auth/session${DECLARED}`;
      const use = { purpose: "request", method: "GET", target, body: bytes("") } as const;
      const late = `WeaveProof ${makeServerProofUse(yield* askAbout(token), use)}`;
      const { accessToken } = yield* tokenFor(token);
      yield* TestClock.adjust(ANSWER_LIFETIME_MS);
      for (let sent = 0; sent < REMOTE_FAILURES_BEFORE_CEILING; sent++) {
        const from = { "x-forwarded-for": `203.0.113.${sent}` };
        const [credential, reason] =
          sent % 2 === 0 ? [late, "stale_proof"] : [`WeaveAccess ${accessToken}`, "proof_required"];
        // Not as signed out, which the app would show to someone who only has to prove it again.
        expect(yield* send("GET", target, credential, undefined, from)).toEqual([401, reason]);
      }
      // Everyone elsewhere shares this ceiling, and it is still untouched.
      expect(
        yield* status(`/api/auth/pairing-token`, "Bearer wrong", "{}", {
          "x-forwarded-for": "198.51.100.1",
        }),
      ).toBe(401);
    }).pipe(Effect.scoped),
  );

  it.effect("answers a wrong proof with a refusal and any other bad sign-in with signed out", () =>
    Effect.gen(function* () {
      const { sessions, askAbout, send } = yield* startServer();
      const { sessionId, token } = yield* sessions.issue(paired);
      const target = `/api/auth/session${DECLARED}`;
      const use = { purpose: "request", method: "GET", target, body: bytes("") } as const;
      const proof = makeServerProofUse(yield* askAbout(token), use);
      const wrong = `WeaveProof ${proof.slice(0, -43)}${"A".repeat(43)}`;
      expect(yield* send("GET", target, wrong)).toEqual([401, "invalid_credential"]);
      yield* sessions.revoke(sessionId);
      expect(yield* send("GET", target, `WeaveProof ${proof}`)).toEqual([200, undefined]);
      expect(yield* send("GET", target, `Bearer ${token}`)).toEqual([200, undefined]);
    }).pipe(Effect.scoped),
  );

  it.effect("counts questions by session, so a session's tickets fill no counter", () =>
    Effect.gen(function* () {
      const { sessions, post } = yield* startServer();
      const issued = yield* sessions.issue(paired);
      const ticket = yield* sessions.issueWebSocketToken(issued.sessionId);
      const { body } = questionAbout(ticket.token);
      for (let asked = 0; asked <= QUESTIONS_PER_SIGN_IN; asked++) {
        const from = { "x-forwarded-for": `10.0.${asked >> 8}.${asked & 255}` };
        expect((yield* post(body, from)).status).toBe(400);
      }
    }).pipe(Effect.scoped),
  );

  it.effect("accepts the token where web access is allowed, until it or its session ends", () =>
    Effect.gen(function* () {
      const { sessions, tokenFor, webAccess } = yield* startServer();
      const { sessionId, token } = yield* sessions.issue(paired);
      const { accessToken } = yield* tokenFor(token);
      expect(yield* webAccess(accessToken)).toBe(sessionId);
      yield* TestClock.adjust(Duration.minutes(3));
      // Ordinary, so the client learns what to do and is never held off for it.
      expect(yield* webAccess(accessToken)).toBe("proof_required");
      const next = yield* tokenFor(token);
      yield* sessions.revoke(sessionId);
      expect(yield* webAccess(next.accessToken)).toBe("revoked_credential");
    }).pipe(Effect.scoped),
  );

  it.effect("takes a proof for exactly the request it was made for, once", () =>
    Effect.gen(function* () {
      const { sessions, askAbout, send } = yield* startServer();
      const { token } = yield* sessions.issue(paired);
      const target = `/api/auth/pairing-token${DECLARED}`;
      const body = '{"scopes":["orchestration:read"]}';
      const prove = Effect.map(
        askAbout(token),
        (answer) =>
          `WeaveProof ${makeServerProofUse(answer, { purpose: "request", method: "POST", target, body: bytes(body) })}`,
      );
      const proof = yield* prove;
      const refused = [401, "invalid_credential"];
      const swapped = '{"scopes":["access:write"]}';
      expect(yield* send("POST", target, yield* prove, swapped)).toEqual([401, "stale_proof"]);
      expect(yield* send("POST", `${target}&more=1`, proof, body)).toEqual(refused);
      expect(yield* send("POST", target, proof, body)).toEqual([200, undefined]);
      expect(yield* send("POST", target, proof, body)).toEqual([401, "stale_proof"]);
      // A browser's own sign-in beside it is neither used nor able to stand in for it.
      const cookie = { cookie: `${sessions.cookieName}=anything` };
      expect(yield* send("POST", target, yield* prove, body, cookie)).toEqual([200, undefined]);
    }).pipe(Effect.scoped),
  );

  it.effect("does not count a late proof as a failed sign-in, but counts a wrong one", () =>
    Effect.gen(function* () {
      const { sessions, askAbout, send } = yield* startServer();
      const { token } = yield* sessions.issue(paired);
      const target = `/api/auth/clients/revoke-others${DECLARED}`;
      const from = { "x-forwarded-for": "203.0.113.9" };
      const use = { purpose: "request", method: "POST", target, body: bytes("") } as const;
      const late = `WeaveProof ${makeServerProofUse(yield* askAbout(token), use)}`;
      yield* TestClock.adjust(ANSWER_LIFETIME_MS);
      for (let sent = 0; sent < 10; sent++) {
        expect(yield* send("POST", target, late, undefined, from)).toEqual([401, "stale_proof"]);
      }
      const wrong = `${late.slice(0, -43)}${"A".repeat(43)}`;
      const statuses: Array<unknown> = [];
      for (let sent = 0; sent < 10; sent++) {
        statuses.push((yield* send("POST", target, wrong, undefined, from))[0]);
      }
      expect(statuses[0]).toBe(401);
      expect(statuses.at(-1)).toBe(429);
    }).pipe(Effect.scoped),
  );
});
