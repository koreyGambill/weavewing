import {
  type AuthServerProofRequest,
  EnvironmentId,
  type ExecutionEnvironmentDescriptor,
} from "@weave/contracts";
import {
  makeServerProof,
  makeServerProofGrantCheck,
  readSignInToken,
  SERVER_PROOF_VERSION,
  type ServerProofSessionState,
} from "@weave/shared/serverProof";
import { describe, expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { makeServerProofHistory, ServerProofHistory } from "../connection/serverProofs.ts";
import * as ClientCapabilities from "../platform/capabilities.ts";
import * as RpcHttp from "../rpc/http.ts";
import * as RemoteEnvironmentAuthorization from "./service.ts";

const ENVIRONMENT_ID = EnvironmentId.make("environment-1");
const ORIGIN = "https://server.example";
const TOKEN = `ZGVzY3JpcHRpb24.${"A".repeat(43)}`;
const READ = `${ORIGIN}/api/read`;
const refusal = (reason: string) => Response.json({ reason }, { status: 401 });

/** What a sample server does differently from one that proves itself and takes every proof. */
interface Behavior {
  state: ServerProofSessionState;
  /** How many of the next questions it answers correctly. */
  correct: number;
  grants: boolean;
  /** How many of the next request proofs it calls late. */
  late: number;
  announces: boolean;
  ticketAudiences: boolean;
}

const start = Effect.fn("test.start")(function* (changed: Partial<Behavior> = {}) {
  const server: Behavior = {
    state: "active",
    correct: Infinity,
    grants: true,
    late: 0,
    announces: true,
    ticketAudiences: true,
    ...changed,
  };
  const sent: Array<string> = [];
  let asked: AuthServerProofRequest;
  const answer = () => ({
    ...readSignInToken(TOKEN)!,
    environmentId: ENVIRONMENT_ID,
    clientNonce: asked.clientNonce,
    offeredVersions: asked.versions,
    version: SERVER_PROOF_VERSION,
    serverNonce: "nonce",
  });
  const descriptor = {
    environmentId: ENVIRONMENT_ID,
    label: "Server",
    platform: { os: "linux", arch: "x64" },
    serverVersion: "0.0.0-test",
    capabilities: {
      repositoryIdentity: true,
      serverProofVersion: SERVER_PROOF_VERSION,
      ...(server.announces ? { serverProofSignIn: true } : {}),
    },
  } as ExecutionEnvironmentDescriptor;
  const fetchFn: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const { pathname } = new URL(request.url);
    const scheme = request.headers.get("authorization")?.split(" ")[0];
    sent.push(`${pathname.split("/").slice(-2).join("/")}${scheme ? ` ${scheme}` : ""}`);
    if (pathname.endsWith("/environment")) return Response.json(descriptor);
    if (pathname.endsWith("/server-proof")) {
      asked = (await request.json()) as AuthServerProofRequest;
      return Response.json({
        version: SERVER_PROOF_VERSION,
        serverNonce: "nonce",
        proof: server.correct-- > 0 ? makeServerProof(answer(), server.state) : "B".repeat(43),
      });
    }
    if (pathname.endsWith("/token")) {
      if (!server.grants) return new Response(null, { status: 500 });
      const grant = { accessToken: "access", expiresInSeconds: 180 };
      return Response.json({ ...grant, check: makeServerProofGrantCheck(answer(), grant) });
    }
    if (pathname.endsWith("/websocket-ticket/rpc") && !server.ticketAudiences) {
      return new Response(null, { status: 404 });
    }
    if (pathname.includes("/websocket-ticket")) {
      return Response.json({ ticket: "ticket", expiresAt: "2026-06-06T01:00:00.000Z" });
    }
    if (scheme === "WeaveAccess") return refusal("proof_required");
    if (scheme === "WeaveProof" && server.late-- > 0) return refusal("stale_proof");
    return Response.json({
      authenticated: true,
      auth: {
        policy: "remote-reachable",
        bootstrapMethods: ["one-time-token"],
        sessionMethods: ["bearer-access-token"],
        sessionCookieName: "session",
      },
      sessionMethod: "bearer-access-token",
      scopes: [],
    });
  };
  let raw: string | null = null;
  const history = yield* makeServerProofHistory({
    read: () => Effect.sync(() => raw),
    write: (_, next) => Effect.sync(() => void (raw = next)),
  });
  const http = RpcHttp.layerRemoteHttpClient(fetchFn);
  const client = Context.get(
    yield* Layer.build(
      RemoteEnvironmentAuthorization.layer.pipe(
        Layer.provide([
          http,
          SecureRandom.layerWebCrypto,
          Layer.succeed(ServerProofHistory, history),
          Layer.succeed(ClientCapabilities.ClientPresentation, { metadata: {} }),
        ]),
      ),
    ),
    RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization,
  );
  const connect = client.authorizeBearer({
    expectedEnvironmentId: ENVIRONMENT_ID,
    httpBaseUrl: ORIGIN,
    wsBaseUrl: "wss://server.example",
    bearerToken: TOKEN,
    connectionMethod: "direct",
    checkedRoute: "direct",
  });
  return {
    server,
    descriptor,
    client,
    connect,
    /** Connects and returns what sends requests on that connection. */
    connected: Effect.gen(function* () {
      const { httpAuthorization } = yield* connect;
      sent.length = 0;
      const base = yield* HttpClient.HttpClient;
      return httpAuthorization._tag === "Proof"
        ? httpAuthorization.withSignIn(base)
        : yield* Effect.die("signed in without proofs");
    }).pipe(Effect.provide(http)),
    takeSent: () => sent.splice(0),
    /** Which checks were recorded as failed. */
    failedChecks: () =>
      (JSON.parse(raw ?? "{}") as { events?: Array<{ kind: string }> }).events?.map(
        ({ kind }) => kind,
      ),
    /** How often the saved sign-in was recorded as sent, by reason. */
    reasons: () =>
      Object.fromEntries(
        Object.entries(
          (JSON.parse(raw ?? "{}") as { savedSignIn?: Record<string, { count: number }> })
            .savedSignIn ?? {},
        ).map(([reason, { count }]) => [reason, count]),
      ),
  };
});

describe("signing in with proofs", () => {
  it.effect.each<[string, Partial<Behavior>, ReadonlyArray<string>, Record<string, number>]>([
    ["question", { correct: 0 }, ["websocket-ticket/rpc Bearer"], { question: 1 }],
    [
      "token",
      { grants: false },
      ["server-proof/token", "websocket-ticket/rpc Bearer"],
      { token: 1 },
    ],
    // No token request, which would only count as another failed sign-in at the server.
    ["ended", { state: "revoked" }, ["websocket-ticket/rpc Bearer"], { ended: 1 }],
  ])("records why connecting sent the saved sign-in: %s", ([, behavior, after, reasons]) =>
    Effect.gen(function* () {
      const app = yield* start(behavior);
      const { httpAuthorization } = yield* app.connect;
      expect(app.takeSent()).toEqual(["weave/environment", "auth/server-proof", ...after]);
      expect(app.reasons()).toEqual(reasons);
      expect(httpAuthorization).toMatchObject({ _tag: "Bearer", sending: expect.anything() });
    }).pipe(Effect.scoped),
  );

  it.effect("records each ticket an older server gets for the saved sign-in", () =>
    Effect.gen(function* () {
      const app = yield* start({ announces: false, ticketAudiences: false });
      yield* app.connect;
      expect(app.reasons()).toEqual({ "no-capability": 1, "second-ticket": 1 });
    }).pipe(Effect.scoped),
  );

  it.effect("asks once more after a late proof, and records only what still fails", () =>
    Effect.gen(function* () {
      const app = yield* start();
      const requests = yield* app.connected;
      app.server.late = 1;
      expect((yield* requests.get(READ)).status).toBe(200);
      expect(app.takeSent()).toEqual([
        "api/read WeaveAccess",
        "auth/server-proof",
        "api/read WeaveProof",
        "auth/server-proof",
        "api/read WeaveProof",
      ]);
      expect(app.reasons()).toEqual({});
      app.server.late = 2;
      expect((yield* requests.get(READ)).status).toBe(200);
      expect(app.takeSent().at(-1)).toBe("api/read Bearer");
      expect(app.reasons()).toEqual({ stale: 1 });
    }).pipe(Effect.scoped),
  );

  it.effect("records requests after a failed question, and bodies it cannot sign", () =>
    Effect.gen(function* () {
      const app = yield* start();
      const requests = yield* app.connected;
      const form = HttpClientRequest.post(READ).pipe(
        HttpClientRequest.bodyStream(Stream.make(new Uint8Array([1])), {
          contentType: "application/octet-stream",
        }),
      );
      yield* Effect.exit(requests.execute(form));
      expect(app.reasons()).toEqual({ unprovable: 1 });
      app.server.correct = 0;
      yield* requests.get(READ);
      yield* requests.get(READ);
      expect(app.reasons()).toEqual({ unprovable: 1, question: 1, pause: 1 });
    }).pipe(Effect.scoped),
  );

  it.effect("opens the socket with a ticket once after one with a proof did not open", () =>
    Effect.gen(function* () {
      const app = yield* start();
      const refused = yield* app.connect;
      expect(refused.signSocketUrl).toBeDefined();
      yield* refused.socketNotOpened!;
      // The check for a better route prepares a connection and opens no socket on it.
      yield* app.connect;
      // Until the next count is saved.
      yield* TestClock.adjust(10_000);
      const next = yield* app.connect;
      expect(next.signSocketUrl!(next.socketUrl)).toBe(next.socketUrl);
      expect(next.socketUrl).toContain("wsTicket=ticket");
      expect(app.reasons()).toEqual({ socket: 2 });
      const after = yield* app.connect;
      expect(after.signSocketUrl!(after.socketUrl)).toContain("wsProof=");
      expect(app.reasons()).toEqual({ socket: 2 });
    }).pipe(Effect.scoped),
  );

  it.effect("reads a session over SSH with a second answer before the saved sign-in has to", () =>
    Effect.gen(function* () {
      const app = yield* start({ late: 1 });
      const check = {
        environmentId: ENVIRONMENT_ID,
        httpBaseUrl: ORIGIN,
        token: TOKEN,
        descriptor: app.descriptor,
        route: "ssh",
      } as const;
      const readSession = Effect.flatMap(app.client.checkServer(check), ({ session }) => session);
      expect(Option.isSome(yield* readSession)).toBe(true);
      expect(app.reasons()).toEqual({});
      app.server.late = 2;
      expect(Option.isNone(yield* readSession)).toBe(true);
      expect(app.reasons()).toEqual({ ssh: 1 });
      expect(app.failedChecks()).toEqual([]);

      // What answers the second question wrongly is as much a mismatch as with the first.
      app.server.late = 1;
      app.server.correct = 1;
      expect(Option.isNone(yield* readSession)).toBe(true);
      expect(app.failedChecks()).toEqual(["mismatch"]);
    }).pipe(Effect.scoped),
  );
});
