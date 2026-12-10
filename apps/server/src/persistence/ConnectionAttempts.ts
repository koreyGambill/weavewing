import * as Context from "effect/Context";
import * as NodeSqliteClient from "@weave/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlSchema from "effect/sql/SqlSchema";

import {
  ConnectionAttempt,
  type ServerListConnectionAttemptsInput,
  type ServerListConnectionAttemptsResult,
} from "@weave/contracts";

import { PersistenceDecodeError, PersistenceSqlError } from "./Errors.ts";

/** The log keeps this many newest attempts; each insert prunes the oldest beyond it. */
export const MAX_CONNECTION_ATTEMPT_ROWS = 20_000;
const DEFAULT_LIST_LIMIT = 200;

export const ConnectionAttemptRecord = ConnectionAttempt.mapFields(
  ({ clientLabel: _, ...rest }) => rest,
);
export type ConnectionAttemptRecord = typeof ConnectionAttemptRecord.Type;

export type ConnectionAttemptsRepositoryError = PersistenceSqlError | PersistenceDecodeError;

export class ConnectionAttemptsRepository extends Context.Service<
  ConnectionAttemptsRepository,
  {
    readonly record: (
      attempt: ConnectionAttemptRecord,
    ) => Effect.Effect<void, ConnectionAttemptsRepositoryError>;
    readonly listRecent: (
      input: ServerListConnectionAttemptsInput,
    ) => Effect.Effect<ServerListConnectionAttemptsResult, ConnectionAttemptsRepositoryError>;
  }
>()("weave/persistence/ConnectionAttempts/ConnectionAttemptsRepository") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const insertRow = SqlSchema.void({
    Request: ConnectionAttemptRecord,
    execute: (row) => sql`
      INSERT INTO connection_attempts (
        occurred_at,
        transport,
        method,
        route,
        outcome,
        status,
        detail,
        session_id,
        client_address,
        device_type,
        user_agent
      )
      VALUES (
        ${row.occurredAt},
        ${row.transport},
        ${row.method},
        ${row.route},
        ${row.outcome},
        ${row.status},
        ${row.detail},
        ${row.sessionId},
        ${row.clientAddress},
        ${row.deviceType},
        ${row.userAgent}
      )
    `,
  });

  const listRows = SqlSchema.findAll({
    Request: Schema.Struct({ limit: Schema.Int }),
    Result: ConnectionAttempt,
    execute: ({ limit }) => sql`
      SELECT
        attempt.occurred_at AS "occurredAt",
        attempt.transport AS "transport",
        attempt.method AS "method",
        attempt.route AS "route",
        attempt.outcome AS "outcome",
        attempt.status AS "status",
        attempt.detail AS "detail",
        attempt.session_id AS "sessionId",
        session.client_label AS "clientLabel",
        attempt.client_address AS "clientAddress",
        attempt.device_type AS "deviceType",
        attempt.user_agent AS "userAgent"
      FROM connection_attempts AS attempt
      LEFT JOIN auth_sessions AS session ON session.session_id = attempt.session_id
      ORDER BY attempt.attempt_id DESC
      LIMIT ${limit}
    `,
  });

  const record: ConnectionAttemptsRepository["Service"]["record"] = Effect.fn(
    "ConnectionAttemptsRepository.record",
  )(function* (attempt) {
    yield* insertRow(attempt).pipe(
      Effect.mapError((cause) =>
        Schema.isSchemaError(cause)
          ? PersistenceDecodeError.fromSchemaError("ConnectionAttempt", cause)
          : new PersistenceSqlError({ operation: "recordConnectionAttempt", cause }),
      ),
    );
    // AUTOINCREMENT ids only grow, so everything this far below the newest is beyond the bound.
    yield* sql`
      DELETE FROM connection_attempts
      WHERE attempt_id <= (SELECT MAX(attempt_id) FROM connection_attempts) - ${MAX_CONNECTION_ATTEMPT_ROWS}
    `.pipe(
      Effect.mapError(
        (cause) => new PersistenceSqlError({ operation: "pruneConnectionAttempts", cause }),
      ),
    );
  });

  const listRecent: ConnectionAttemptsRepository["Service"]["listRecent"] = (input) =>
    listRows({ limit: input.limit ?? DEFAULT_LIST_LIMIT }).pipe(
      NodeSqliteClient.readOnly,
      Effect.map((attempts) => ({ attempts })),
      Effect.mapError((cause) =>
        Schema.isSchemaError(cause)
          ? PersistenceDecodeError.fromSchemaError("ConnectionAttempt", cause)
          : new PersistenceSqlError({ operation: "listConnectionAttempts", cause }),
      ),
      Effect.withSpan("ConnectionAttemptsRepository.listRecent"),
    );

  return ConnectionAttemptsRepository.of({ record, listRecent });
});

export const layer = Layer.effect(ConnectionAttemptsRepository, make);
