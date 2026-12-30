import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { AuthServerProofResult, EnvironmentHttpApi, EnvironmentId } from "@weave/contracts";
import {
  makeServerProofAsk,
  readSignInToken,
  SERVER_PROOF_VERSION,
  verifyServerProof,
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
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as EnvironmentAuth from "./EnvironmentAuth.ts";
import * as AuthHttp from "./http.ts";
import { QUESTIONS_PER_WINDOW, QUESTION_WINDOW_MS } from "./ServerProofs.ts";
import * as ServerSecretStore from "./ServerSecretStore.ts";
import * as SessionStore from "./SessionStore.ts";

const ENVIRONMENT_ID = EnvironmentId.make("test-environment");
const CLIENT_NONCE = "A".repeat(43);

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
const startServer = Effect.gen(function* () {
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
      HttpApiBuilder.layer(AuthTestApi).pipe(
        Layer.provide(AuthHttp.layer),
        Layer.provide(AuthHttp.layerAuthenticatedAuth),
        Layer.provide(Layer.succeedContext(auth)),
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
  return {
    post,
    signInFrom,
    stateOf,
    sessions: Context.get(auth, SessionStore.SessionStore),
    sql: Context.get(auth, SqlClient.SqlClient),
  };
});

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("ServerProofs", (it) => {
  it.effect("proves itself to a sign-in it issued and says what became of it", () =>
    Effect.gen(function* () {
      const { sessions, stateOf } = yield* startServer;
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
      const { sessions, sql, stateOf } = yield* startServer;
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
      const { post, sessions, sql } = yield* startServer;
      const other = yield* startServer;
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
      const { post, sessions, signInFrom } = yield* startServer;
      const issued = yield* sessions.issue({ method: "bearer-access-token" });
      const { body } = questionAbout(issued.token);
      const from = (address: string, question: unknown = body) =>
        Effect.map(post(question, { "x-forwarded-for": address }), ({ status }) => status);

      const wrong = { ...body, check: "A".repeat(43) };
      for (let asked = 0; asked < QUESTIONS_PER_WINDOW; asked++) yield* from("203.0.113.1", wrong);
      expect(yield* from("203.0.113.1")).toBe(429);
      expect(yield* from("203.0.113.2")).toBe(200);
      // A rejected sign-in from there is still answered as one, not with a wait.
      expect(yield* signInFrom("203.0.113.1", issued.token)).toBe(200);
      expect(yield* signInFrom("203.0.113.1", "wrong")).toBe(401);

      yield* TestClock.adjust(QUESTION_WINDOW_MS);
      expect(yield* from("203.0.113.1")).toBe(200);
    }).pipe(Effect.scoped),
  );
});
