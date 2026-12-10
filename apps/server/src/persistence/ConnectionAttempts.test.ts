import * as NodeServices from "@effect/platform-node/NodeServices";
import { AuthSessionId } from "@weave/contracts";
import { assert, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as AuthSessions from "./AuthSessions.ts";
import * as ConnectionAttempts from "./ConnectionAttempts.ts";
import * as SqlitePersistence from "./Sqlite.ts";

const layer = Layer.merge(ConnectionAttempts.layer, AuthSessions.layer).pipe(
  Layer.provideMerge(SqlitePersistence.layerMemory),
  Layer.provideMerge(NodeServices.layer),
);

const attempt = (outcome: string): ConnectionAttempts.ConnectionAttemptRecord => ({
  occurredAt: DateTime.makeUnsafe("2026-12-10T12:00:00.000Z"),
  transport: "websocket",
  method: "GET",
  route: "/ws",
  outcome,
  status: outcome === "connected" ? 101 : 401,
  detail: null,
  sessionId: null,
  clientAddress: "192.0.2.10",
  deviceType: "mobile",
  userAgent: null,
});

it.layer(layer)("ConnectionAttemptsRepository", (it) => {
  it.effect("keeps only the newest attempts once the log reaches its bound", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const repository = yield* ConnectionAttempts.ConnectionAttemptsRepository;
      yield* sql`
        WITH RECURSIVE seq(n) AS (
          SELECT 1 UNION ALL SELECT n + 1 FROM seq WHERE n < ${ConnectionAttempts.MAX_CONNECTION_ATTEMPT_ROWS}
        )
        INSERT INTO connection_attempts (
          occurred_at, transport, method, route, outcome, status, device_type
        )
        SELECT '2026-12-01T00:00:00.000Z', 'http', 'GET', '/api/old', 'seeded', 401, 'unknown'
        FROM seq
      `;

      yield* repository.record(attempt("connected"));

      const [counts] = yield* sql<{ readonly total: number; readonly seeded: number }>`
        SELECT COUNT(*) AS total, SUM(outcome = 'seeded') AS seeded FROM connection_attempts
      `;
      assert.strictEqual(counts?.total, ConnectionAttempts.MAX_CONNECTION_ATTEMPT_ROWS);
      assert.strictEqual(counts?.seeded, ConnectionAttempts.MAX_CONNECTION_ATTEMPT_ROWS - 1);
      const [newest] = (yield* repository.listRecent({ limit: 1 })).attempts;
      assert.strictEqual(newest?.outcome, "connected");
    }),
  );

  it.effect("prunes attempts older than the retention period", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const repository = yield* ConnectionAttempts.ConnectionAttemptsRepository;
      yield* sql`DELETE FROM connection_attempts`;
      const recordAt = (outcome: string, occurredAt: string) =>
        repository.record({ ...attempt(outcome), occurredAt: DateTime.makeUnsafe(occurredAt) });

      yield* recordAt("expired_session", "2026-10-01T00:00:00.000Z");
      yield* recordAt("unknown_session", "2026-11-11T00:00:00.000Z");
      yield* recordAt("connected", "2026-12-10T00:00:00.000Z");

      const { attempts } = yield* repository.listRecent({});
      assert.deepStrictEqual(
        attempts.map((row) => row.outcome),
        ["connected", "unknown_session"],
      );
    }),
  );

  it.effect("lists newest first with the label of the attempt's session", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const repository = yield* ConnectionAttempts.ConnectionAttemptsRepository;
      yield* sql`DELETE FROM connection_attempts`;
      yield* (yield* AuthSessions.AuthSessionRepository).create({
        sessionId: AuthSessionId.make("labelled-session"),
        subject: "one-time-token",
        scopes: [],
        method: "bearer-access-token",
        client: {
          label: "Test phone",
          ipAddress: null,
          userAgent: null,
          deviceType: "mobile",
          os: null,
          browser: null,
        },
        issuedAt: DateTime.makeUnsafe("2026-12-10T00:00:00.000Z"),
        expiresAt: DateTime.makeUnsafe("2026-12-11T00:00:00.000Z"),
      });
      yield* repository.record(attempt("missing_credential"));
      yield* repository.record({
        ...attempt("expired_session"),
        sessionId: AuthSessionId.make("labelled-session"),
      });

      const { attempts } = yield* repository.listRecent({});
      assert.deepStrictEqual(
        attempts.map((row) => [row.outcome, row.sessionId, row.clientLabel]),
        [
          ["expired_session", "labelled-session", "Test phone"],
          ["missing_credential", null, null],
        ],
      );
    }),
  );
});
