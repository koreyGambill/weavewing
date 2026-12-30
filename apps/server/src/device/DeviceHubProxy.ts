import { requestUrl } from "../requestUrl.ts";
// Loopback-only hubs expose shell execution or unauthenticated actions.
// Proxy with environment read scope for streams and operate scope for input and tuning.
import {
  AuthOrchestrationReadScope,
  AuthOrchestrationOperateScope,
  type DeviceHostId,
} from "@weave/contracts";
import * as ByteSize from "effect/ByteSize";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import {
  HttpClient,
  HttpClientRequest,
  HttpMethod,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import * as Socket from "effect/socket/Socket";
import * as NodeSocket from "@effect/platform-node/NodeSocket";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import { authenticateMediaRequest } from "../auth/http.ts";
import { streamWhileSessionLasts, whileSessionLasts } from "../auth/sessionLifetime.ts";
import * as DeviceService from "./DeviceService.ts";
import { repeatStillFrame } from "./mjpegStillFrame.ts";

const ALLOWED_PATHS: ReadonlyArray<RegExp> = [
  /^\/api\/devices$/,
  /^\/vendor\/serve-sim\/api$/,
  /^\/vendor\/serve-sim\/api\/screenshot$/,
  /^\/vendor\/serve-sim\/api\/event-log(\/events)?$/,
  /^\/vendor\/serve-sim\/helper\/[^/]+\/(stream\.mjpeg|stream\.avcc|config|health|ax|foreground)$/,
  /^\/vendor\/serve-sim\/helper\/[^/]+\/panel\/(1|3)\/stream\.avcc$/,
  /^\/vendor\/serve-sim\/helper\/[^/]+\/webrtc\/(offer|close)$/,
  /^\/vendor\/serve-sim\/appstate$/,
  /^\/vendor\/serve-emu\/api$/,
  /^\/vendor\/serve-emu\/api\/(devices|screenshot|stream-mode|stream-settings|accessibility|fold)$/,
  /^\/vendor\/serve-emu\/health$/,
];

// Paths that take methods besides GET; one missing from ALLOWED_PATHS takes no GET.
const MUTABLE_PATHS: ReadonlyArray<RegExp> = [
  /^\/vendor\/serve-sim\/api\/screenshot$/,
  // WebRTC signalling: opening and closing a view of the stream, so read scope.
  /^\/vendor\/serve-sim\/helper\/[^/]+\/webrtc\/(offer|close)$/,
  /^\/vendor\/serve-emu\/webrtc\/(offer|close)$/,
  /^\/vendor\/serve-emu\/api\/(screenshot|stream-mode|stream-settings)$/,
  /^\/vendor\/serve-emu\/api\/fold$/,
];

const ALLOWED_WS_PATHS: ReadonlyArray<RegExp> = [
  /^\/api\/devices\/ws$/,
  /^\/vendor\/serve-sim\/helper\/ws$/,
  /^\/vendor\/serve-emu\/ws$/,
];

const DROPPED_REQUEST_HEADERS = new Set([
  "host",
  "connection",
  "upgrade",
  "sec-websocket-key",
  "sec-websocket-version",
  "sec-websocket-extensions",
  "sec-websocket-protocol",
  "cookie",
  "authorization",
  "dpop",
  "content-length",
  "accept-encoding",
  // The client's HTTPS hop makes the hub reject our loopback Origin over a proxied HTTPS origin.
  "x-forwarded-proto",
]);

const isWebSocketUpgrade = (request: HttpServerRequest.HttpServerRequest) =>
  request.headers.upgrade?.toLowerCase() === "websocket";

const forwardHeaders = (request: HttpServerRequest.HttpServerRequest, origin: string) => {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(request.headers)) {
    if (DROPPED_REQUEST_HEADERS.has(name) || value === undefined) continue;
    headers[name] = value;
  }
  // serve-emu refuses mutations whose Origin differs from the request origin.
  if (request.headers.origin !== undefined) headers.origin = origin;
  return headers;
};

// Effect drops its listeners before closing a socket that is still connecting, and `ws` then
// emits an `error` nobody handles, which exits the server.
export const upstreamWebSocketConstructor = Layer.effect(
  Socket.WebSocketConstructor,
  Effect.gen(function* () {
    const make = yield* Socket.WebSocketConstructor;
    return (url, options) => {
      const socket = make(url, options);
      socket.addEventListener("error", () => undefined);
      return socket;
    };
  }),
).pipe(Layer.provide(NodeSocket.layerWebSocketConstructor));

const proxyWebSocket = Effect.fn("DeviceHubProxy.proxyWebSocket")(function* (
  request: HttpServerRequest.HttpServerRequest,
  upstreamUrl: string,
  protocols: ReadonlyArray<string> = [],
  headers: Readonly<Record<string, string>> = {},
) {
  const client = yield* request.upgrade;
  const upstream = yield* Socket.makeWebSocket(upstreamUrl, {
    openTimeout: "10 seconds",
    ...(protocols.length > 0 ? { protocols: [...protocols] } : {}),
    ...(Object.keys(headers).length > 0 ? { headers: { ...headers } } : {}),
  }).pipe(Effect.provide(upstreamWebSocketConstructor));
  yield* Effect.scoped(
    Effect.gen(function* () {
      const writeToClient = yield* client.writer;
      const writeToUpstream = yield* upstream.writer;
      return yield* Effect.raceFirst(
        pumpFrames(upstream, writeToClient),
        pumpFrames(client, writeToUpstream),
      );
    }),
  ).pipe(Effect.ignoreCause);
  return HttpServerResponse.empty();
});

const pumpFrames =
  /* Frame pumping runs continuously; a span per frame stream adds no diagnostic value. */
  Effect.fnUntraced(function* (source: Socket.Socket, sink: Socket.Writer) {
    const { pull } = yield* source.reader;
    while (true) {
      yield* sink.writeAll(yield* pull);
    }
  });

class WebRtcCloseError extends Schema.TaggedError<WebRtcCloseError>()("WebRtcCloseError", {
  reason: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}

const WebRtcSignal = Schema.fromJsonString(
  Schema.Struct({ sessionId: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(256)) }),
);
const decodeWebRtcSignal = Schema.decodeUnknownOption(WebRtcSignal);
const encodeWebRtcSignal = Schema.encodeSync(WebRtcSignal);
const WEBRTC_SIGNAL_MAX_BYTES = 256 * 1024;

/** Where a view is closed. The host's address is not part of it, because a reconnect changes it. */
interface WebRtcView {
  readonly hostId: DeviceHostId;
  readonly closePath: string;
  readonly search: string;
  readonly viewer: string;
}

const CLOSE_RETRY_EVERY = Duration.seconds(2);
const CLOSE_GIVE_UP_AFTER = Duration.minutes(10);

/**
 * Closes the WebRTC views of ended sessions. Their pictures go straight from the helper to the
 * viewer, so ending our own connection does not stop them.
 */
export const makeWebRtcViews = Effect.gen(function* () {
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const devices = yield* DeviceService.DeviceService;
  const httpClient = yield* HttpClient.HttpClient;
  const views = yield* FiberMap.make<string>();
  // The session belongs to it: another one may use the same viewer id, and must neither replace
  // nor end this watch.
  const key = (session: EnvironmentAuth.AuthenticatedSession, view: WebRtcView) =>
    JSON.stringify([session.sessionId, view.hostId, view.closePath, view.search, view.viewer]);

  // Looks the host up on every attempt. It may be reconnecting, and then listens elsewhere.
  const close = Effect.fn("DeviceHubProxy.closeWebRtcView")(function* (view: WebRtcView) {
    const ready = yield* devices.currentReadiness(view.hostId);
    if (ready === null) return yield* new WebRtcCloseError({ reason: "host-not-connected" });
    const target = ready.upstream
      ? yield* ready.upstream(view.closePath, new URLSearchParams(view.search))
      : { url: `${ready.hub.origin}${view.closePath}${view.search && `?${view.search}`}` };
    // The host no longer has this device, so there is no picture of it either.
    if (target === null) return;
    const response = yield* httpClient
      .execute(
        HttpClientRequest.post(target.url).pipe(
          HttpClientRequest.setHeaders({ ...("headers" in target ? target.headers : {}) }),
          HttpClientRequest.bodyText(
            encodeWebRtcSignal({ sessionId: view.viewer }),
            "application/json",
          ),
        ),
      )
      .pipe(
        Effect.timeout("10 seconds"),
        Effect.mapError((cause) => new WebRtcCloseError({ reason: "unreachable", cause })),
      );
    if (response.status >= 300 && response.status !== 404) {
      return yield* new WebRtcCloseError({ reason: `status-${response.status}` });
    }
  }, Effect.scoped);

  return {
    opened: (session: EnvironmentAuth.AuthenticatedSession, view: WebRtcView) =>
      FiberMap.run(
        views,
        key(session, view),
        auth.awaitSessionEnd(session).pipe(
          Effect.andThen(
            close(view).pipe(
              Effect.retry(Schedule.spaced(CLOSE_RETRY_EVERY)),
              Effect.timeoutOrElse({
                duration: CLOSE_GIVE_UP_AFTER,
                orElse: () =>
                  Effect.logError(
                    "A removed device may still see a phone's picture: its host could not be told to close it. Restart device support on that host to end it.",
                    { hostId: view.hostId, path: view.closePath },
                  ),
              }),
            ),
          ),
        ),
      ),
    closed: (session: EnvironmentAuth.AuthenticatedSession, view: WebRtcView) =>
      FiberMap.remove(views, key(session, view)),
  };
});

const proxyHttp = Effect.fn("DeviceHubProxy.proxyHttp")(function* (
  request: HttpServerRequest.HttpServerRequest,
  session: EnvironmentAuth.AuthenticatedSession,
  upstreamUrl: string,
  extraHeaders: Readonly<Record<string, string>> = {},
  /** The body when it has been read here already. */
  text?: string,
) {
  const httpClient = HttpClient.withScope(yield* HttpClient.HttpClient);
  const method = request.method;
  if (!HttpMethod.isHttpMethod(method)) {
    return HttpServerResponse.text("Method Not Allowed", { status: 405 });
  }
  const read = EnvironmentAuth.provenRequestBody(request);
  const upstreamRequest = HttpClientRequest.make(method)(upstreamUrl).pipe(
    HttpClientRequest.setHeaders({
      ...forwardHeaders(request, new URL(upstreamUrl).origin),
      ...extraHeaders,
    }),
    method === "GET" || method === "HEAD"
      ? (self) => self
      : text !== undefined
        ? HttpClientRequest.bodyText(text, request.headers["content-type"])
        : read !== undefined
          ? HttpClientRequest.bodyUint8Array(read, request.headers["content-type"])
          : // A bare stream body is sent as octet-stream; serve-sim refuses WebRTC
            // offers that are not application/json.
            HttpClientRequest.bodyStream(request.stream, {
              contentType: request.headers["content-type"],
            }),
  );
  const response = yield* httpClient.execute(upstreamRequest);
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(response.headers)) {
    // A cookie from an upstream such as an Expo Simulators session's preview host would land on T3's origin.
    if (
      name === "content-encoding" ||
      name === "transfer-encoding" ||
      name === "connection" ||
      name === "set-cookie"
    ) {
      continue;
    }
    if (value !== undefined) headers[name] = value;
  }
  // Long-lived MJPEG and AVCC responses must not be buffered by compression.
  headers["cache-control"] = "no-store, no-transform";
  const body = headers["content-type"]?.startsWith("multipart/x-mixed-replace")
    ? repeatStillFrame(response.stream)
    : response.stream;
  return HttpServerResponse.stream(yield* streamWhileSessionLasts(session, body), {
    status: response.status,
    headers,
    ...(headers["content-type"] ? { contentType: headers["content-type"] } : {}),
  });
});

type WebRtcViews = Effect.Success<typeof makeWebRtcViews>;

// The request span already covers this handler.
const makeHandler = Effect.fnUntraced(function* (views: WebRtcViews) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const url = requestUrl(request);
  if (Option.isNone(url)) {
    return HttpServerResponse.text("Bad Request", { status: 400 });
  }
  const hubPath = url.value.pathname.slice(DeviceService.DEVICE_HUB_ROUTE_PREFIX.length) || "/";
  const upgrade = isWebSocketUpgrade(request);
  const matches = (paths: ReadonlyArray<RegExp>) => paths.some((pattern) => pattern.test(hubPath));
  const allowed = upgrade
    ? matches(ALLOWED_WS_PATHS)
    : matches(ALLOWED_PATHS) || matches(MUTABLE_PATHS);
  if (!allowed) {
    return HttpServerResponse.text("Not Found", { status: 404 });
  }
  const readOnly = request.method === "GET" || request.method === "HEAD";
  if (!upgrade && !matches(readOnly ? ALLOWED_PATHS : MUTABLE_PATHS)) {
    return HttpServerResponse.text("Method Not Allowed", { status: 405 });
  }
  const controlsDevice =
    (upgrade && hubPath !== "/api/devices/ws") ||
    (!readOnly && /\/api\/(stream-(mode|settings)|fold)$/.test(hubPath));
  const session = yield* authenticateMediaRequest(
    controlsDevice ? AuthOrchestrationOperateScope : AuthOrchestrationReadScope,
  );
  const devices = yield* DeviceService.DeviceService;
  const ready = yield* devices.currentReadiness(url.value.searchParams.get("hostId") ?? undefined);
  if (!ready) {
    return HttpServerResponse.text("Device hub is not running", { status: 503 });
  }
  // Consume the auth ticket here; never forward it to the hub.
  const upstreamSearch = new URLSearchParams(url.value.search);
  upstreamSearch.delete("wsTicket");
  upstreamSearch.delete("wsProof");
  upstreamSearch.delete("hostId");
  const search = upstreamSearch.size > 0 ? `?${upstreamSearch.toString()}` : "";
  const screenshotDevice = upstreamSearch.get("device");
  if (
    screenshotDevice &&
    ["/vendor/serve-sim/api/screenshot", "/vendor/serve-emu/api/screenshot"].includes(hubPath)
  ) {
    const { png } = yield* devices.screenshot({ hostId: ready.hostId, deviceId: screenshotDevice });
    return HttpServerResponse.uint8Array(png, {
      contentType: "image/png",
      headers: { "cache-control": "no-store, no-transform" },
    });
  }
  // Hosts with several upstreams (one per cloud session) route and authenticate requests themselves.
  const routed = ready.upstream ? yield* ready.upstream(hubPath, upstreamSearch) : undefined;
  if (routed === null) {
    return HttpServerResponse.text("Not Found", { status: 404 });
  }
  const upstreamUrl = routed?.url ?? `${ready.hub.origin}${hubPath}${search}`;
  if (upgrade) {
    return yield* whileSessionLasts(
      session,
      proxyWebSocket(
        request,
        upstreamUrl.replace(/^http/, "ws"),
        routed?.protocols,
        routed?.headers,
      ),
    );
  }
  const signal = /\/webrtc\/(offer|close)$/.exec(hubPath)?.[1];
  if (signal === undefined || request.method !== "POST") {
    return yield* proxyHttp(request, session, upstreamUrl, routed?.headers);
  }
  const text = yield* request.text.pipe(
    Effect.provideService(HttpServerRequest.MaxBodySize, ByteSize.bytes(WEBRTC_SIGNAL_MAX_BYTES)),
    Effect.option,
  );
  const viewer = Option.flatMap(text, decodeWebRtcSignal);
  // A view without an id could not be closed again when its session ends.
  if (Option.isNone(text) || Option.isNone(viewer)) {
    return HttpServerResponse.text("Bad Request", { status: 400 });
  }
  const view = {
    hostId: ready.hostId,
    closePath: hubPath.replace(/offer$/, "close"),
    search: upstreamSearch.toString(),
    viewer: viewer.value.sessionId,
  };
  const answer = proxyHttp(request, session, upstreamUrl, routed?.headers, text.value);
  if (signal === "offer") {
    // However the offer ended, the helper may have opened the view. Only afterwards, because a
    // close that overtakes the offer closes nothing.
    return yield* Effect.uninterruptible(answer).pipe(Effect.ensuring(views.opened(session, view)));
  }
  const response = yield* answer;
  if (response.status < 300) yield* views.closed(session, view);
  return response;
});

export const layer = Layer.unwrap(
  Effect.map(makeWebRtcViews, (views) =>
    HttpRouter.add("*", `${DeviceService.DEVICE_HUB_ROUTE_PREFIX}/*`, makeHandler(views)),
  ),
);
