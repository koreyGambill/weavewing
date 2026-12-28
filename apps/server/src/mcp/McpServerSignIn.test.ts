import * as PlatformNodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import type { McpSignInStatus } from "@weave/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { HttpClient, HttpClientResponse, HttpServer } from "effect/http";
import * as NetAddress from "effect/net/NetAddress";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as McpServerSignIn from "./McpServerSignIn.ts";

const SERVER = { name: "watch", url: "https://mcp.example.com/mcp" } as const;
const PROXY = "http://127.0.0.1:3773/api/mcp-proxy/";

interface Seen {
  readonly method: string;
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly body: string;
}

/** A provider that issues `access-1`, then `access-2` on renewal, and accepts only the newest. */
const setup = Effect.gen(function* () {
  const seen: Array<Seen> = [];
  let issued = 0;
  const json = (value: unknown, status = 200) =>
    new Response(JSON.stringify(value), {
      status,
      headers: { "content-type": "application/json" },
    });
  const reply = (request: Seen): Response => {
    const { pathname } = new URL(request.url);
    if (pathname === "/.well-known/oauth-protected-resource/mcp") {
      return json({
        authorization_servers: ["https://auth.example.com"],
        scopes_supported: ["mcp"],
      });
    }
    if (pathname === "/.well-known/oauth-authorization-server") {
      return json({
        authorization_endpoint: "https://auth.example.com/authorize",
        token_endpoint: "https://auth.example.com/token",
        registration_endpoint: "https://auth.example.com/register",
      });
    }
    if (pathname === "/register") return json({ client_id: "client-1" }, 201);
    if (pathname === "/token") {
      issued += 1;
      return json({
        access_token: `access-${issued}`,
        refresh_token: `refresh-${issued}`,
        expires_in: 3600,
      });
    }
    if (pathname === "/mcp") {
      return request.headers["authorization"] === `Bearer access-${issued}`
        ? json({ ok: true })
        : new Response(null, { status: 401 });
    }
    return new Response(null, { status: 404 });
  };
  const http = Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) =>
      Effect.sync(() => {
        const entry: Seen = {
          method: request.method,
          url: request.url,
          headers: { ...request.headers },
          body:
            request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : "",
        };
        seen.push(entry);
        return HttpClientResponse.fromWeb(request, reply(entry));
      }),
    ),
  );
  const build = Layer.build(
    McpServerSignIn.layer.pipe(
      Layer.provide(http),
      Layer.provide(
        ServerSettings.layerTest({
          mcpServers: {
            [SERVER.name]: {
              enabled: true,
              transport: {
                type: "http",
                url: SERVER.url,
                headers: [{ name: "X-Region", value: "us", sensitive: false }],
              },
            },
          },
        }),
      ),
      Layer.provide(
        Layer.mock(HttpServer.HttpServer)({
          address: NetAddress.inetAddressFromIpStringUnsafe("127.0.0.1", 3773),
        }),
      ),
    ),
  ).pipe(Effect.map((context) => Context.get(context, McpServerSignIn.McpServerSignIn)));
  const service = yield* build;
  const updates = yield* Queue.unbounded<McpSignInStatus>();
  yield* Stream.runForEach(service.subscribe(), (value) => Queue.offer(updates, value)).pipe(
    Effect.forkScoped,
  );
  expect(yield* Queue.take(updates)).toEqual({ signedIn: [] });
  const signIn = Effect.gen(function* () {
    const { authorizationUrl } = yield* service.begin(SERVER);
    const page = new URL(authorizationUrl);
    yield* service.complete({ state: page.searchParams.get("state")!, code: "code-1" });
    return page;
  });
  const tools = {
    servers: [
      {
        name: SERVER.name,
        transport: {
          type: "http" as const,
          url: SERVER.url,
          headers: [{ name: "X-Region", value: "us", sensitive: false }],
        },
      },
    ],
    disabledSkills: [],
    fingerprint: "before",
  };
  return { service, seen, updates, signIn, tools, build };
});

const testLayer = ServerSecretStore.layer.pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "mcp-sign-in-" })),
  Layer.provideMerge(
    Layer.mergeAll(NodeServices.layer, PlatformNodeCrypto.layer, Sqlite.layerMemory),
  ),
);

describe("McpServerSignIn", () => {
  it.effect("signs in with PKCE and keeps the sign-in across a restart", () =>
    Effect.gen(function* () {
      const { seen, updates, signIn, build } = yield* setup;
      const page = yield* signIn;

      expect(page.origin + page.pathname).toBe("https://auth.example.com/authorize");
      expect(Object.fromEntries(page.searchParams)).toMatchObject({
        response_type: "code",
        client_id: "client-1",
        redirect_uri: "http://127.0.0.1:3773/api/mcp-sign-in/callback",
        code_challenge_method: "S256",
        resource: SERVER.url,
        scope: "mcp",
      });
      const exchange = new URLSearchParams(
        seen.find((entry) => entry.url.endsWith("/token"))!.body,
      );
      expect(exchange.get("grant_type")).toBe("authorization_code");
      expect(exchange.get("code")).toBe("code-1");
      expect(exchange.get("code_verifier")).toMatch(/^[\w-]{43}$/);
      expect(yield* Queue.take(updates)).toEqual({ signedIn: [SERVER] });

      const restarted = yield* build;
      const again = yield* Stream.runHead(restarted.subscribe());
      expect(Option.getOrThrow(again)).toEqual({ signedIn: [SERVER] });
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("refuses a callback that was already used or never started", () =>
    Effect.gen(function* () {
      const { service, signIn } = yield* setup;
      const page = yield* signIn;
      const replay = yield* service
        .complete({ state: page.searchParams.get("state")!, code: "code-1" })
        .pipe(Effect.flip);
      expect(replay.reason).toBe("expired");
      const unknown = yield* service
        .begin({ name: "other", url: "https://elsewhere.example.com/mcp" })
        .pipe(Effect.flip);
      expect(unknown.reason).toBe("serverNotFound");
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("gives agents the proxy and never the token, and renews behind it", () =>
    Effect.gen(function* () {
      const { service, seen, signIn, tools } = yield* setup;
      expect(yield* service.route(tools)).toBe(tools);
      yield* signIn;

      const routed = yield* service.route(tools);
      const transport = routed.servers[0]!.transport;
      if (transport.type !== "http") throw new Error("expected a URL server");
      expect(transport.url.startsWith(PROXY)).toBe(true);
      expect(JSON.stringify(routed)).not.toContain("access-1");
      expect(routed.fingerprint).not.toBe("before");
      const request = {
        key: transport.url.slice(PROXY.length),
        authorization: transport.headers[0]!.value,
        method: "POST" as const,
        headers: { "content-type": "application/json", cookie: "session=1" },
        body: new TextEncoder().encode("{}"),
      };

      expect(
        Option.isNone(yield* service.forward({ ...request, authorization: "Bearer nope" })),
      ).toBe(true);
      const first = Option.getOrThrow(yield* service.forward(request));
      expect(first.status).toBe(200);
      expect(seen.at(-1)!.headers).toMatchObject({
        authorization: "Bearer access-1",
        "x-region": "us",
        "content-type": "application/json",
      });
      expect(seen.at(-1)!.headers["cookie"]).toBeUndefined();

      // Past its lifetime the token is renewed before the request goes out.
      yield* TestClock.adjust("2 hours");
      const second = Option.getOrThrow(yield* service.forward(request));
      expect(second.status).toBe(200);
      expect(seen.at(-1)!.headers["authorization"]).toBe("Bearer access-2");
      // Renewing changes nothing an agent session was started with.
      expect((yield* service.route(tools)).fingerprint).toBe(routed.fingerprint);

      yield* service.signOut(SERVER);
      expect(yield* service.route(tools)).toBe(tools);
      expect(Option.isNone(yield* service.forward(request))).toBe(true);
    }).pipe(Effect.provide(testLayer)),
  );
});
