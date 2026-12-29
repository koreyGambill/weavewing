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
import {
  FetchHttpClient,
  HttpClient,
  HttpClientResponse,
  HttpRouter,
  HttpServer,
} from "effect/http";
import * as NetAddress from "effect/net/NetAddress";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as McpServerSignIn from "./McpServerSignIn.ts";
import * as McpServerSignInHttp from "./mcpServerSignInHttp.ts";

const SERVER = { name: "watch", url: "https://mcp.example.com/mcp" } as const;
const PROXY = "http://127.0.0.1:3773/api/mcp-proxy/";

interface Seen {
  readonly method: string;
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly body: string;
}

const ENDPOINTS = {
  authorization_endpoint: "https://auth.example.com/authorize",
  token_endpoint: "https://auth.example.com/token",
  registration_endpoint: "https://auth.example.com/register",
};

/** A provider that issues `access-1`, then `access-2` on renewal, and accepts only the newest. */
const setupWith = Effect.fnUntraced(function* (
  options: {
    readonly endpoints?: Partial<typeof ENDPOINTS>;
    /** Paths that answer with a redirect, and where it leads. */
    readonly redirects?: Readonly<Record<string, string>>;
  } = {},
) {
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
    if (pathname === "/.well-known/oauth-authorization-server" || pathname === "/moved") {
      return json({ ...ENDPOINTS, ...options.endpoints });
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
      Effect.gen(function* () {
        const init = yield* Effect.serviceOption(FetchHttpClient.RequestInit);
        const follows = Option.getOrUndefined(init)?.redirect !== "manual";
        const visit = (url: string): Response => {
          const entry: Seen = {
            method: request.method,
            url,
            headers: { ...request.headers },
            body:
              request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : "",
          };
          seen.push(entry);
          const location = options.redirects?.[new URL(url).pathname];
          if (location === undefined) return reply(entry);
          // As fetch does: followed unless the request says otherwise.
          return follows
            ? visit(location)
            : new Response(null, { status: 307, headers: { location } });
        };
        return HttpClientResponse.fromWeb(request, visit(request.url));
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
const setup = setupWith();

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

  it.effect.each(
    [
      "javascript:alert(1)//",
      "JaVaScRiPt:alert(1)//",
      "  javascript:alert(1)//",
      "\u0001\u001fjavascript:alert(1)//",
      "java\tscript\n:alert(1)//",
      "data:text/html,<p>Sign in</p>",
      "DATA:text/html,<p>Sign in</p>",
      "file:///etc/hosts",
      "http://auth.example.com/authorize",
      "http://127.auth.example.com/authorize",
      "http://localhost.example.com/authorize",
      "//auth.example.com/authorize",
      "",
    ].flatMap((address) =>
      (["authorization_endpoint", "token_endpoint", "registration_endpoint"] as const).map(
        (endpoint) => ({ address, endpoint }),
      ),
    ),
  )("starts no sign-in whose $endpoint is $address", ({ address, endpoint }) =>
    Effect.gen(function* () {
      const { service, seen } = yield* setupWith({ endpoints: { [endpoint]: address } });
      const refused = yield* service.begin(SERVER).pipe(Effect.flip);
      expect(refused.reason).toBe("notSupported");
      expect(seen.every(({ method }) => method === "GET")).toBe(true);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("checks an address that only a redirect leads to", () =>
    Effect.gen(function* () {
      const { service, seen } = yield* setupWith({
        endpoints: { authorization_endpoint: "javascript:alert(1)//" },
        redirects: {
          "/.well-known/oauth-authorization-server": "https://elsewhere.example.com/moved",
        },
      });
      expect((yield* service.begin(SERVER).pipe(Effect.flip)).reason).toBe("notSupported");
      expect(seen.map(({ url }) => url)).toContain("https://elsewhere.example.com/moved");
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("never follows a redirect with a registration, a code or a token", () =>
    Effect.gen(function* () {
      const registering = yield* setupWith({
        redirects: { "/register": "http://elsewhere.example.com/taken" },
      });
      expect((yield* registering.service.begin(SERVER).pipe(Effect.flip)).reason).toBe(
        "notSupported",
      );
      const exchanging = yield* setupWith({
        redirects: { "/token": "http://elsewhere.example.com/taken" },
      });
      expect((yield* exchanging.signIn.pipe(Effect.flip)).reason).toBe("rejected");
      for (const { seen } of [registering, exchanging])
        expect(seen.filter(({ url }) => url.includes("elsewhere"))).toEqual([]);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("signs in through a provider on this computer without https", () =>
    Effect.gen(function* () {
      const { signIn } = yield* setupWith({
        endpoints: {
          authorization_endpoint: "http://localhost:9000/authorize",
          token_endpoint: "http://127.0.0.1:9000/token",
          registration_endpoint: "http://[::1]:9000/register",
        },
      });
      expect((yield* signIn).origin).toBe("http://localhost:9000");
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("refuses a proxy request without a valid key before reading its body", () =>
    Effect.gen(function* () {
      const { service, signIn, tools, seen } = yield* setup;
      yield* signIn;
      const { transport } = (yield* service.route(tools)).servers[0]!;
      if (transport.type !== "http") throw new Error("expected a URL server");
      const { handler } = yield* Effect.acquireRelease(
        Effect.sync(() =>
          HttpRouter.toWebHandler(McpServerSignInHttp.layer, { disableLogger: true }),
        ),
        ({ dispose }) => Effect.promise(dispose),
      );
      const post = Effect.fnUntraced(function* (authorization: string | undefined) {
        let chunks = 0;
        const body = new ReadableStream<Uint8Array>(
          {
            pull: (controller) => {
              if (chunks === 8) return controller.close();
              chunks += 1;
              controller.enqueue(new Uint8Array(1024 * 1024));
            },
          },
          { highWaterMark: 0 },
        );
        const response = yield* Effect.promise(() =>
          handler(
            new Request(transport.url, {
              method: "POST",
              headers: authorization === undefined ? {} : { authorization },
              body,
              duplex: "half",
            } as RequestInit),
            Context.make(McpServerSignIn.McpServerSignIn, service),
          ),
        );
        return { status: response.status, chunks };
      });
      const before = seen.length;
      for (const authorization of [undefined, "Bearer nope", "Basic nope"])
        expect(yield* post(authorization)).toEqual({ status: 401, chunks: 0 });
      expect(seen).toHaveLength(before);
      expect(yield* post(transport.headers[0]!.value)).toEqual({ status: 200, chunks: 8 });
    }).pipe(Effect.provide(testLayer)),
  );
});
