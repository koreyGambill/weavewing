// @effect-diagnostics nodeBuiltinImport:off globalFetchInEffect:off - drives the listeners over real sockets, as a remote client would.
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentHttpApi } from "@weave/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Etag from "effect/http/Etag";
import * as HttpPlatform from "effect/http/HttpPlatform";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as AuthHttp from "../auth/http.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as TailcatListener from "./TailcatListener.ts";

class AuthTestApi extends HttpApi.make("environment").add(EnvironmentHttpApi.groups.auth) {}

const layerConfig = ServerConfig.layerTest(process.cwd(), { prefix: "weave-tailcat-listener-" });
const layerPlatform = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);

// The real auth routes on one HTTP server, reachable on its own loopback port and through the
// tailcat listener.
const layerServer = (limits: Parameters<typeof TailcatListener.layerWithLimits>[0]) =>
  HttpRouter.serve(
    HttpApiBuilder.layer(AuthTestApi).pipe(
      Layer.provide(AuthHttp.layer),
      Layer.provide(AuthHttp.layerAuthenticatedAuth),
      Layer.provide(
        EnvironmentAuth.layer.pipe(
          Layer.provide(ManagedPolicy.layerTest()),
          Layer.provideMerge(SqlitePersistence.layerMemory),
          Layer.provide(ServerSecretStore.layer),
          Layer.provide(ServerEnvironment.layerIdentity),
        ),
      ),
      Layer.provideMerge(HttpPlatform.layer.pipe(Layer.provideMerge(Etag.layerWeak))),
    ),
    { disableLogger: true },
  ).pipe(
    Layer.provideMerge(
      Layer.unwrap(
        Effect.gen(function* () {
          const listener = yield* TailcatListener.TailcatListener;
          return NodeHttpServer.layer(
            () => {
              const server = NodeHttp.createServer();
              listener.attach(server);
              return server;
            },
            { port: 0, host: "127.0.0.1" },
          );
        }),
      ),
    ),
    Layer.provideMerge(TailcatListener.layerWithLimits(limits)),
    Layer.provideMerge(ServerSecretStore.layer),
    Layer.provide(layerConfig),
    Layer.provideMerge(layerPlatform),
  );

const signInWithWrongCode = (port: number) =>
  Effect.promise(() =>
    fetch(`http://127.0.0.1:${port}/api/auth/browser-session`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ credential: "wrong-code" }),
    }).then((response) => response.status),
  );

const awaitClose = (socket: NodeNet.Socket) =>
  Effect.callback<void>((resume) => {
    if (socket.destroyed) return resume(Effect.void);
    socket.once("close", () => resume(Effect.void));
  });

describe("TailcatListener", () => {
  it.live("counts failed sign-ins over tailcat while the main loopback listener stays exempt", () =>
    Effect.gen(function* () {
      const address = (yield* HttpServer.HttpServer).address;
      if (typeof address === "string" || !("port" in address)) throw new Error("no TCP address");
      const tailcatPort = yield* (yield* TailcatListener.TailcatListener).port;

      const overLoopback: Array<number> = [];
      for (let i = 0; i < 6; i++) overLoopback.push(yield* signInWithWrongCode(address.port));
      expect(overLoopback).toEqual([401, 401, 401, 401, 401, 401]);

      const overTailcat: Array<number> = [];
      for (let i = 0; i < 6; i++) overTailcat.push(yield* signInWithWrongCode(tailcatPort));
      expect(overTailcat).toEqual([401, 401, 401, 401, 401, 429]);
    }).pipe(
      Effect.provide(
        layerServer({
          maxConnections: TailcatListener.TAILCAT_MAX_CONNECTIONS,
          requestDeadline: TailcatListener.TAILCAT_REQUEST_DEADLINE,
        }),
      ),
    ),
  );

  it.live("refuses connections over its cap and closes ones that send no request in time", () =>
    Effect.gen(function* () {
      const tailcatPort = yield* (yield* TailcatListener.TailcatListener).port;
      const connect = () =>
        Effect.callback<NodeNet.Socket>((resume) => {
          const socket = NodeNet.connect(tailcatPort, "127.0.0.1", () =>
            resume(Effect.succeed(socket)),
          );
        });

      const silent = yield* connect();
      const overCap = yield* connect();
      yield* awaitClose(overCap);
      expect(silent.destroyed).toBe(false);
      yield* awaitClose(silent);
    }).pipe(Effect.provide(layerServer({ maxConnections: 1, requestDeadline: "200 millis" }))),
  );
});
