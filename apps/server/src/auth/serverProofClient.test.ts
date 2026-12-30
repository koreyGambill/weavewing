// @effect-diagnostics nodeBuiltinImport:off globalFetch:off -- real ports, so the stand-in can take one over
import * as NodeHttp from "node:http";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AuthStandardClientScopes,
  EnvironmentHttpApi,
  EnvironmentId,
  ENVIRONMENT_DESCRIPTOR_PATH,
  type ExecutionEnvironmentDescriptor,
} from "@weave/contracts";
import { SERVER_PROOF_VERSION } from "@weave/shared/serverProof";
import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import * as RemoteEnvironmentAuthorization from "../../../../packages/client-runtime/src/authorization/service.ts";
import {
  makeServerProofHistory,
  ServerProofHistory,
  type StoredServerProofs,
} from "../../../../packages/client-runtime/src/connection/serverProofs.ts";
import {
  BearerConnectionTarget,
  type PreparedHttpAuthorization,
} from "../../../../packages/client-runtime/src/connection/model.ts";
import { resolveDeviceHubAccess } from "../../../../packages/client-runtime/src/state/deviceHubAccess.ts";
import { executeAuthenticatedEnvironmentHttpRequest } from "../../../../packages/client-runtime/src/state/environmentHttpAuth.ts";
import * as ClientCapabilities from "../../../../packages/client-runtime/src/platform/capabilities.ts";
import { layerRemoteHttpClient } from "../../../../packages/client-runtime/src/rpc/http.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as EnvironmentAuth from "./EnvironmentAuth.ts";
import * as AuthHttp from "./http.ts";
import * as ServerSecretStore from "./ServerSecretStore.ts";
import * as SessionStore from "./SessionStore.ts";

const ENVIRONMENT_ID = EnvironmentId.make("sample-environment");
const descriptor = {
  environmentId: ENVIRONMENT_ID,
  label: "Sample server",
  platform: { os: "linux", arch: "x64" },
  serverVersion: "0.0.0-test",
  capabilities: {
    repositoryIdentity: true,
    serverProofVersion: SERVER_PROOF_VERSION,
    serverProofSignIn: true,
  },
} as ExecutionEnvironmentDescriptor;

const TARGET = new BearerConnectionTarget({
  environmentId: ENVIRONMENT_ID,
  label: descriptor.label,
  connectionId: "sample",
});

class AuthTestApi extends HttpApi.make("environment").add(EnvironmentHttpApi.groups.auth) {}

/** Answers everything a sign-in asks for, with a check value of its own making. */
const standIn = NodeHttp.createServer((request, response) => {
  const body =
    request.url === ENVIRONMENT_DESCRIPTOR_PATH
      ? descriptor
      : request.url === "/api/auth/server-proof"
        ? { version: SERVER_PROOF_VERSION, serverNonce: "any", proof: "B".repeat(43) }
        : { ticket: "any", expiresAt: "2030-01-01T00:00:00.000Z" };
  request.resume();
  response.writeHead(200, { "content-type": "application/json", connection: "close" });
  response.end(JSON.stringify(body));
});

it.effect("tells the paired server from another program that takes over its port", () =>
  Effect.gen(function* () {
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
        Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "weave-proof-client-" })),
      ),
    );
    const { token } = yield* Context.get(auth, SessionStore.SessionStore).issue({
      method: "bearer-access-token",
      subject: "one-time-token",
      scopes: AuthStandardClientScopes,
    });
    const real = NodeHttp.createServer();
    // A kept connection could be reused just as its server stops, which fails the next sign-in.
    real.on("request", (_, response) => response.setHeader("connection", "close"));
    const routes = Layer.mergeAll(
      HttpApiBuilder.layer(AuthTestApi).pipe(
        Layer.provide(AuthHttp.layer),
        Layer.provide(AuthHttp.layerAuthenticatedAuth),
      ),
      HttpRouter.add(
        "GET",
        ENVIRONMENT_DESCRIPTOR_PATH,
        Effect.succeed(HttpServerResponse.jsonUnsafe(descriptor)),
      ),
    ).pipe(Layer.provide(Layer.succeedContext(auth)));

    let raw: string | null = null;
    const history = yield* makeServerProofHistory({
      read: () => Effect.sync(() => raw),
      write: (_, next) => Effect.sync(() => void (raw = next)),
    });
    const sent: Array<{ readonly path: string; readonly text: string }> = [];
    const spy: typeof fetch = async (input, init) => {
      const request = new Request(input, init);
      sent.push({
        path: new URL(request.url).pathname,
        text: `${request.url} ${JSON.stringify([...request.headers])} ${await request.clone().text()}`,
      });
      return fetch(request);
    };
    const signature = token.split(".")[1]!;
    /** The paths of the requests since the last call, marked where one carried the sign-in itself. */
    const takeSent = () =>
      sent
        .splice(0)
        .map(({ path, text }) => (text.includes(signature) ? `${path} (saved sign-in)` : path));
    const client = Context.get(
      yield* Layer.build(
        RemoteEnvironmentAuthorization.layer.pipe(
          Layer.provide([
            layerRemoteHttpClient(spy),
            Layer.succeed(ServerProofHistory, history),
            Layer.succeed(ClientCapabilities.ClientPresentation, { metadata: {} }),
          ]),
        ),
      ),
      RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization,
    );
    const signIn = (port: number) =>
      client.authorizeBearer({
        expectedEnvironmentId: ENVIRONMENT_ID,
        httpBaseUrl: `http://127.0.0.1:${port}`,
        wsBaseUrl: `ws://127.0.0.1:${port}`,
        bearerToken: token,
        connectionMethod: "direct",
        checkedRoute: "direct",
      });
    const recorded = (isThere: (stored: StoredServerProofs) => boolean) =>
      history.watch(ENVIRONMENT_ID).pipe(
        Stream.filter((stored) => stored !== undefined && isThere(stored)),
        Stream.runHead,
        Effect.map(Option.getOrThrow),
      );

    let authorization: PreparedHttpAuthorization | undefined;
    const sendAs = (
      prepared: Parameters<typeof executeAuthenticatedEnvironmentHttpRequest>[0]["prepared"],
    ) =>
      executeAuthenticatedEnvironmentHttpRequest({
        prepared,
        group: "auth",
        method: "GET",
        url: (urls) => urls.session(),
        timeoutMs: 5_000,
        request: ({ client, headers }) => client.session({ headers }),
      }).pipe(Effect.provide(layerRemoteHttpClient(spy)));

    const port = yield* Effect.scoped(
      Effect.gen(function* () {
        yield* Layer.build(
          HttpRouter.serve(routes, { disableListenLog: true, disableLogger: true }).pipe(
            Layer.provide(NodeHttpServer.layer(() => real, { host: "127.0.0.1", port: 0 })),
            Layer.provide(Layer.succeedContext(auth)),
          ),
        );
        const address = real.address();
        if (address === null || typeof address === "string") return yield* Effect.die("no port");
        const { httpAuthorization, signSocketUrl, socketUrl } = yield* signIn(address.port);
        expect(yield* recorded(({ proven }) => proven !== undefined)).toMatchObject({
          events: [],
        });
        const signed = signSocketUrl!(`${socketUrl}?a=one%20two&b=+`);
        expect(signed).not.toContain(signature);
        const opened = yield* Context.get(
          auth,
          EnvironmentAuth.EnvironmentAuth,
        ).authenticateWebSocketUpgrade(
          HttpServerRequest.fromWeb(new Request(signed.replace("ws:", "http:"))),
          "rpc",
        );
        expect(opened.subject).toBe("one-time-token");
        expect(takeSent()).toEqual([
          ENVIRONMENT_DESCRIPTOR_PATH,
          "/api/auth/server-proof",
          "/api/auth/server-proof/token",
        ]);

        const prepared = {
          environmentId: ENVIRONMENT_ID,
          label: descriptor.label,
          socketUrl,
          httpBaseUrl: `http://127.0.0.1:${address.port}`,
          httpAuthorization,
          target: TARGET,
        };
        expect(yield* sendAs(prepared)).toMatchObject({ authenticated: true });
        expect(takeSent()).toEqual([
          "/api/auth/session",
          "/api/auth/server-proof",
          "/api/auth/session",
        ]);
        // Not open to the three-minute token: the first request learns it, the next goes straight on.
        const ticket = "/api/auth/websocket-ticket/media";
        yield* resolveDeviceHubAccess({ prepared, hubBasePath: "/hub" }).pipe(
          Effect.provide(layerRemoteHttpClient(spy)),
        );
        expect(takeSent()).toEqual([ticket, "/api/auth/server-proof", ticket]);
        yield* resolveDeviceHubAccess({ prepared, hubBasePath: "/hub" }).pipe(
          Effect.provide(layerRemoteHttpClient(spy)),
        );
        expect(takeSent()).toEqual(["/api/auth/server-proof", ticket]);
        authorization = httpAuthorization;
        return address.port;
      }),
    );

    yield* Effect.acquireRelease(
      Effect.callback<void>((resume) => {
        standIn.listen(port, "127.0.0.1", () => resume(Effect.void));
      }),
      () => Effect.sync(() => standIn.close()),
    );
    // Recorded only: the sign-in goes on as before.
    const besideStandIn = yield* signIn(port);
    expect(besideStandIn).toMatchObject({
      socketUrl: expect.stringContaining("wsTicket=any"),
      httpAuthorization: { _tag: "Bearer" },
    });
    expect(takeSent()).toEqual([
      ENVIRONMENT_DESCRIPTOR_PATH,
      "/api/auth/server-proof",
      "/api/auth/websocket-ticket/rpc (saved sign-in)",
    ]);
    expect(yield* recorded(({ events }) => events.length > 0)).toMatchObject({
      proven: {},
      events: [{ kind: "mismatch", address: `http://127.0.0.1:${port}`, count: 1 }],
    });

    // Every use of the saved sign-in counts, also what that connection sends from then on.
    yield* Effect.exit(
      sendAs({
        environmentId: ENVIRONMENT_ID,
        httpBaseUrl: `http://127.0.0.1:${port}`,
        httpAuthorization: besideStandIn.httpAuthorization,
        target: TARGET,
      }),
    );
    expect(takeSent()).toEqual(["/api/auth/session (saved sign-in)"]);
    expect((JSON.parse(raw ?? "{}") as StoredServerProofs).savedSignIn).toMatchObject({
      question: { count: 1 },
      connection: { count: 1 },
    });

    // So does an open connection whose sign-in was replaced, without a question for each request.
    const renewed = yield* authorization?._tag === "Proof"
      ? authorization.withToken(token)
      : Effect.die("no proofs");
    const prepared = {
      environmentId: ENVIRONMENT_ID,
      httpBaseUrl: `http://127.0.0.1:${port}`,
      httpAuthorization: renewed,
      target: TARGET,
    };
    yield* Effect.exit(sendAs(prepared));
    yield* Effect.exit(sendAs(prepared));
    expect(takeSent()).toEqual([
      "/api/auth/server-proof",
      "/api/auth/session (saved sign-in)",
      "/api/auth/session (saved sign-in)",
    ]);
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);
