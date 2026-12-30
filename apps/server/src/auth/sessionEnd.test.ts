// @effect-diagnostics nodeBuiltinImport:off globalFetch:off globalFetchInEffect:off - real sockets and streams against a real server.
import * as NodeHttp from "node:http";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeWS from "@effect/platform-node/NodeWS";
import {
  type AuthSessionId,
  DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
  EnvironmentHttpApi,
  LOCAL_DEVICE_HOST_ID,
  SPEECH_STREAM_PATH,
} from "@weave/contracts";
import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Redacted from "effect/Redacted";
import { FetchHttpClient, HttpRouter, HttpServer } from "effect/http";
import * as Etag from "effect/http/Etag";
import * as HttpPlatform from "effect/http/HttpPlatform";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import { revokeSession } from "../cli/revokeSession.ts";
import * as ServerConfig from "../config.ts";
import * as DeviceHubProxy from "../device/DeviceHubProxy.ts";
import * as DeviceService from "../device/DeviceService.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ServerBrowser from "../preview/ServerBrowser.ts";
import * as ServerBrowserStream from "../preview/ServerBrowserStream.ts";
import { holdServerOwnershipLock } from "../serverOwnership.ts";
import { persistServerRuntimeState } from "../serverRuntimeState.ts";
import * as SpeechService from "../speech/SpeechService.ts";
import { speechStreamRouteLayer } from "../speech/stream.ts";
import * as ConnectionAttemptLog from "./ConnectionAttemptLog.ts";
import * as EnvironmentAuth from "./EnvironmentAuth.ts";
import * as AuthHttp from "./http.ts";
import * as ServerSecretStore from "./ServerSecretStore.ts";

class AuthTestApi extends HttpApi.make("environment").add(EnvironmentHttpApi.groups.auth) {}

/** Stands in for the program that shows a phone: a socket, a live picture and WebRTC signalling. */
const phoneHelper = Effect.acquireRelease(
  Effect.promise(async () => {
    const signals: Array<string> = [];
    const server = NodeHttp.createServer((request, response) => {
      if (request.url?.includes("/webrtc/")) {
        let body = "";
        request.on("data", (chunk) => (body += chunk));
        request.on("end", () => {
          signals.push(`${request.url} ${body}`);
          response.end("{}");
        });
        return;
      }
      response.writeHead(200, { "content-type": "application/octet-stream" });
      response.write("picture");
    });
    const sockets = new NodeWS.WebSocketServer({ server });
    sockets.on("connection", (socket) => socket.send("ready"));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (typeof address !== "object" || address === null) throw new Error("No port");
    return { server, sockets, signals, origin: `http://127.0.0.1:${address.port}` };
  }),
  ({ server, sockets }) =>
    Effect.promise(async () => {
      for (const client of sockets.clients) client.terminate();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }),
);

const openSocket = (url: string, onOpen?: (socket: WebSocket) => void) => {
  const first = Promise.withResolvers<void>();
  const closed = Promise.withResolvers<void>();
  const socket = new WebSocket(url);
  socket.addEventListener("open", () => onOpen?.(socket));
  socket.addEventListener("message", () => first.resolve());
  socket.addEventListener("close", () => {
    first.reject(new Error(`Closed before it was used: ${url}`));
    closed.resolve();
  });
  return {
    ready: first.promise,
    closed: closed.promise,
    isOpen: () => socket.readyState === 1,
    hangUp: () => socket.close(),
  };
};

const openPicture = async (url: string) => {
  const hangUp = new AbortController();
  const response = await fetch(url, { signal: hangUp.signal });
  const reader = response.body!.getReader();
  await reader.read();
  let open = true;
  const closed = (async () => {
    try {
      while (!(await reader.read()).done);
    } catch {
      // A cut connection ends the picture too.
    }
    open = false;
  })();
  return { closed, isOpen: () => open, hangUp: () => hangUp.abort() };
};

it.live.each(["the app's route", "the command"] as const)(
  "revoking through %s ends every long-lived connection of that device only",
  (way) =>
    Effect.gen(function* () {
      const helper = yield* phoneHelper;
      const fs = yield* FileSystem.FileSystem;
      const statePath = `${yield* fs.makeTempDirectoryScoped()}/server-runtime.json`;
      const layerConfig = ServerConfig.layerTest(process.cwd(), { prefix: "weave-session-end-" });
      const layerAuth = EnvironmentAuth.layer.pipe(
        Layer.provide(ManagedPolicy.layerTest()),
        Layer.provide(SqlitePersistence.layerMemory),
        Layer.provideMerge(ServerSecretStore.layer),
        Layer.provide(ServerEnvironment.layerIdentity),
        Layer.provide(layerConfig),
      );
      const platform = HttpPlatform.layer.pipe(
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, Etag.layerWeak)),
      );
      const services = yield* Layer.build(
        HttpRouter.serve(
          Layer.mergeAll(
            HttpApiBuilder.layer(AuthTestApi).pipe(
              Layer.provide(AuthHttp.layer),
              Layer.provide(AuthHttp.layerAuthenticatedAuth),
            ),
            speechStreamRouteLayer,
            ServerBrowserStream.routeLayer,
            DeviceHubProxy.layer,
          ),
          { disableLogger: true, disableListenLog: true },
        ).pipe(
          Layer.provide(
            Layer.mergeAll(
              Layer.mock(ConnectionAttemptLog.ConnectionAttemptLog)({ record: () => Effect.void }),
              Layer.mock(SpeechService.SpeechService)({
                startStream: () =>
                  Effect.succeed({
                    feed: () => Effect.never,
                    finish: Effect.never,
                  } as unknown as SpeechService.SpeechStream),
              }),
              Layer.mock(ServerBrowser.ServerBrowser)({
                attachViewer: () =>
                  Effect.gen(function* () {
                    const output = yield* Queue.make<ServerBrowser.ServerBrowserViewerOutput>();
                    yield* Queue.offer(output, { _tag: "viewport", width: 1, height: 1 });
                    return { output, input: () => Effect.void };
                  }),
              }),
              Layer.succeed(DeviceService.DeviceService, {
                currentReadiness: () =>
                  Effect.succeed({ hostId: LOCAL_DEVICE_HOST_ID, hub: { origin: helper.origin } }),
              } as unknown as DeviceService.DeviceService["Service"]),
              FetchHttpClient.layer,
              layerConfig,
            ),
          ),
          Layer.provideMerge(layerAuth),
          Layer.provideMerge(NodeHttpServer.layerTest),
          Layer.provide(platform),
        ),
      );
      const auth = Context.get(services, EnvironmentAuth.EnvironmentAuth);
      const origin = HttpServer.formatAddress(Context.get(services, HttpServer.HttpServer).address);

      const connect = Effect.fn("sessionEndTest.connect")(function* (viewer: string) {
        const session = yield* auth.issueSession({});
        // Each media ticket opens one connection, as in the clients.
        const address = Effect.fnUntraced(function* (path: string, protocol: "ws" | "http") {
          const { ticket } = yield* auth.issueWebSocketTicket(
            { sessionId: session.sessionId },
            { use: "media" },
          );
          const url = new URL(path, origin.replace(/^http/, protocol));
          url.searchParams.set(
            "wsTicket",
            Redacted.isRedacted(ticket) ? Redacted.value(ticket) : ticket,
          );
          return url.href;
        });
        const hub = "/api/device-hub/vendor/serve-sim/helper";
        const speech = openSocket(yield* address(SPEECH_STREAM_PATH, "ws"), (socket) =>
          socket.send(
            JSON.stringify({ type: "start", options: DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS }),
          ),
        );
        const browser = openSocket(
          yield* address("/api/preview-stream/ws?threadId=thread&tabId=tab", "ws"),
        );
        const phone = openSocket(yield* address(`${hub}/ws?device=phone`, "ws"));
        yield* Effect.promise(() => Promise.all([speech.ready, browser.ready, phone.ready]));
        const pictureUrl = yield* address(`${hub}/phone/stream.avcc`, "http");
        const picture = yield* Effect.promise(() => openPicture(pictureUrl));
        const offerUrl = yield* address(`${hub}/phone/webrtc/offer`, "http");
        const offer = yield* Effect.promise(() =>
          fetch(offerUrl, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ type: "offer", sessionId: viewer }),
          }),
        );
        expect(offer.status).toBe(200);
        const connections = { speech, browser, phone, picture };
        // The server waits 20 s for connections that are still open when it stops.
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => Object.values(connections).forEach(({ hangUp }) => hangUp())),
        );
        return { sessionId: session.sessionId, connections };
      });
      const lost = yield* connect("lost-viewer");
      const other = yield* connect("other-viewer");

      const revoke = Effect.fn("sessionEndTest.revoke")(function* (sessionId: AuthSessionId) {
        if (way === "the command") {
          yield* holdServerOwnershipLock(statePath);
          yield* persistServerRuntimeState({
            path: statePath,
            state: {
              version: 1,
              pid: process.pid,
              ownerId: "owner",
              port: Number(new URL(origin).port),
              origin,
              startedAt: "2026-01-01T00:00:00.000Z",
            },
          });
          return yield* revokeSession(statePath, sessionId).pipe(
            Effect.provideService(EnvironmentAuth.EnvironmentAuth, auth),
            Effect.provide(FetchHttpClient.layer),
          );
        }
        const owner = yield* auth.issueSession({});
        return yield* Effect.promise(async () => {
          const response = await fetch(`${origin}/api/auth/clients/revoke`, {
            method: "POST",
            headers: {
              authorization: `Bearer ${owner.token}`,
              "content-type": "application/json",
            },
            body: JSON.stringify({ sessionId }),
          });
          return (await response.json()) as unknown;
        });
      });
      expect(yield* revoke(lost.sessionId)).toEqual(
        way === "the command"
          ? { revoked: true, connections: "ended" }
          : { revoked: true, endsConnections: true },
      );

      const ended = yield* Effect.forEach(
        Object.entries(lost.connections),
        ([name, { closed }]) =>
          Effect.promise(() => closed).pipe(
            Effect.as([name, "ended"]),
            Effect.timeoutOrElse({
              duration: "5 seconds",
              orElse: () => Effect.succeed([name, "still open"]),
            }),
          ),
        { concurrency: "unbounded" },
      );
      expect(ended).toEqual([
        ["speech", "ended"],
        ["browser", "ended"],
        ["phone", "ended"],
        ["picture", "ended"],
      ]);
      // The WebRTC picture does not pass this server, so its helper is told to end it.
      const closeSignal = '/vendor/serve-sim/helper/phone/webrtc/close {"sessionId":"lost-viewer"}';
      yield* Effect.promise(() => expect.poll(() => helper.signals).toContain(closeSignal));
      expect(helper.signals.filter((signal) => signal.includes("close"))).toEqual([closeSignal]);
      expect(
        Object.entries(other.connections).map(([name, connection]) => [name, connection.isOpen()]),
      ).toEqual([
        ["speech", true],
        ["browser", true],
        ["phone", true],
        ["picture", true],
      ]);
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);
