// @effect-diagnostics nodeBuiltinImport:off -- the stand-in must take over a real port
import * as NodeHttp from "node:http";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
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
  capabilities: { repositoryIdentity: true, serverProofVersion: SERVER_PROOF_VERSION },
} as ExecutionEnvironmentDescriptor;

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
    const client = Context.get(
      yield* Layer.build(
        RemoteEnvironmentAuthorization.layer.pipe(
          Layer.provide([
            layerRemoteHttpClient(fetch),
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
        yield* signIn(address.port);
        expect(yield* recorded(({ proven }) => proven !== undefined)).toMatchObject({
          events: [],
        });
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
    expect((yield* signIn(port)).socketUrl).toContain("wsTicket=any");
    expect(yield* recorded(({ events }) => events.length > 0)).toMatchObject({
      proven: {},
      events: [{ kind: "mismatch", address: `http://127.0.0.1:${port}`, count: 1 }],
    });
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);
