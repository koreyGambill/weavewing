import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { AuthServerProofResult, EnvironmentHttpApi, EnvironmentId } from "@weave/contracts";
import { readSignInToken, verifyServerProof } from "@weave/shared/serverProof";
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
  const ask = (body: Record<string, unknown>, headers: Record<string, string> = {}) =>
    client.execute(
      HttpClientRequest.post("/api/auth/server-proof", { headers }).pipe(
        HttpClientRequest.bodyJsonUnsafe({ version: 1, clientNonce: CLIENT_NONCE, ...body }),
      ),
    );
  /** What the holder of `token` reads from the server's answer about it. */
  const stateOf = (token: string) =>
    Effect.gen(function* () {
      const { description, signature } = readSignInToken(token)!;
      const answer = yield* ask({ session: description }).pipe(
        Effect.flatMap(HttpClientResponse.schemaBodyJson(AuthServerProofResult)),
      );
      return verifyServerProof({
        signature,
        description,
        environmentId: ENVIRONMENT_ID,
        clientNonce: CLIENT_NONCE,
        ...answer,
      });
    });
  return {
    ask,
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

  it.effect("cannot prove itself to a sign-in another server issued under the same id", () =>
    Effect.gen(function* () {
      const [server, other] = [yield* startServer, yield* startServer];
      const issued = yield* other.sessions.issue({ method: "bearer-access-token" });
      expect(yield* server.stateOf(issued.token)).toBeNull();
    }).pipe(Effect.scoped),
  );

  it.effect("answers alike whether a session exists, and changes nothing by answering", () =>
    Effect.gen(function* () {
      const { ask, sessions, sql, stateOf } = yield* startServer;
      const issued = yield* sessions.issue({ method: "bearer-access-token", extendsOnUse: true });
      const forgotten = yield* sessions.issue({ method: "bearer-access-token" });
      yield* sql`DELETE FROM auth_sessions WHERE session_id = ${forgotten.sessionId}`;
      const rows = sql`SELECT * FROM auth_sessions`;
      const before = yield* rows;
      yield* TestClock.adjust(Duration.days(5));

      const answers = yield* Effect.forEach([issued, forgotten], ({ token }) =>
        ask({ session: readSignInToken(token)!.description }).pipe(
          Effect.flatMap((response) =>
            Effect.map(response.text, (body) => ({
              status: response.status,
              body: body.replaceAll(/[\w-]{43}/g, "*"),
            })),
          ),
        ),
      );
      expect(answers[0]).toEqual({ status: 200, body: '{"serverNonce":"*","proof":"*"}' });
      expect(answers[1]).toEqual(answers[0]);
      expect(yield* stateOf(forgotten.token)).toBe("unknown");
      expect(yield* rows).toEqual(before);
    }).pipe(Effect.scoped),
  );

  it.effect("answers only about saved sign-ins, and only bounded questions", () =>
    Effect.gen(function* () {
      const { ask, sessions } = yield* startServer;
      const browser = yield* sessions.issue({ method: "browser-session-cookie" });
      const ticket = yield* sessions.issueWebSocketToken(browser.sessionId);
      const issued = yield* sessions.issue({ method: "bearer-access-token" });
      const session = readSignInToken(issued.token)!.description;
      const questions = [
        { session: readSignInToken(browser.token)!.description },
        { session: readSignInToken(ticket.token)!.description },
        { session: `browser-session:v1:${browser.sessionId}` },
        { session: "A".repeat(4_097) },
        { session, clientNonce: "short" },
        { session, version: 2 },
      ];
      const statuses = yield* Effect.forEach(questions, (question) =>
        Effect.map(ask(question), (response) => response.status),
      );
      expect(statuses).toEqual(questions.map(() => 400));
    }).pipe(Effect.scoped),
  );

  it.effect("holds off an address that asks too often, without holding off its sign-in", () =>
    Effect.gen(function* () {
      const { ask, sessions } = yield* startServer;
      const issued = yield* sessions.issue({ method: "bearer-access-token" });
      const session = readSignInToken(issued.token)!.description;
      const from = (address: string) =>
        Effect.map(ask({ session }, { "x-forwarded-for": address }), ({ status }) => status);

      for (let asked = 0; asked < QUESTIONS_PER_WINDOW; asked++) yield* from("203.0.113.1");
      expect(yield* from("203.0.113.1")).toBe(429);
      expect(yield* from("203.0.113.2")).toBe(200);
      expect((yield* sessions.verify(issued.token)).sessionId).toBe(issued.sessionId);

      yield* TestClock.adjust(QUESTION_WINDOW_MS);
      expect(yield* from("203.0.113.1")).toBe(200);
    }).pipe(Effect.scoped),
  );
});
