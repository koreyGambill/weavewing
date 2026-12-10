import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as TestClock from "effect/testing/TestClock";

import * as ConnectionAttempts from "../persistence/ConnectionAttempts.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ConnectionAttemptLog from "./ConnectionAttemptLog.ts";

const layer = ConnectionAttemptLog.layer.pipe(
  Layer.provideMerge(SqlitePersistence.layerMemory),
  Layer.provideMerge(NodeServices.layer),
);

const requestFrom = (remoteAddress: string) =>
  ({
    method: "GET",
    url: "/api/auth/session",
    headers: {},
    source: { remoteAddress },
  }) as unknown as HttpServerRequest.HttpServerRequest;

const missing = { outcome: "missing_credential", status: 401 };

const outcomesByAddress = Effect.gen(function* () {
  const attemptLog = yield* ConnectionAttemptLog.ConnectionAttemptLog;
  const { attempts } = yield* attemptLog.listRecent({ limit: 1_000 });
  const counts: Record<string, number> = {};
  for (const attempt of attempts) {
    const key = `${attempt.clientAddress} ${attempt.outcome} ${attempt.detail ?? ""}`.trim();
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
});

it.effect("limits each address per window and records what it suppressed", () =>
  Effect.gen(function* () {
    const attemptLog = yield* ConnectionAttemptLog.ConnectionAttemptLog;
    const flooding = requestFrom("192.0.2.1");
    for (let i = 0; i < ConnectionAttemptLog.ATTEMPTS_PER_ADDRESS_WINDOW + 5; i++) {
      yield* attemptLog.record(flooding, missing);
    }
    yield* attemptLog.record(requestFrom("192.0.2.2"), missing);

    assert.deepStrictEqual(yield* outcomesByAddress, {
      "192.0.2.1 missing_credential": ConnectionAttemptLog.ATTEMPTS_PER_ADDRESS_WINDOW,
      "192.0.2.2 missing_credential": 1,
    });

    yield* TestClock.adjust(Duration.millis(ConnectionAttemptLog.ADDRESS_WINDOW_MS));
    yield* attemptLog.record(flooding, missing);

    assert.deepStrictEqual(yield* outcomesByAddress, {
      "192.0.2.1 missing_credential": ConnectionAttemptLog.ATTEMPTS_PER_ADDRESS_WINDOW + 1,
      "192.0.2.1 suppressed 5 attempts": 1,
      "192.0.2.2 missing_credential": 1,
    });
  }).pipe(Effect.provide(layer)),
);

it.effect("writes a closed window's suppressed count without waiting for another attempt", () =>
  Effect.gen(function* () {
    const attemptLog = yield* ConnectionAttemptLog.ConnectionAttemptLog;
    for (let i = 0; i < ConnectionAttemptLog.ATTEMPTS_PER_ADDRESS_WINDOW + 2; i++) {
      yield* attemptLog.record(requestFrom("192.0.2.3"), missing);
    }

    yield* TestClock.adjust(Duration.millis(ConnectionAttemptLog.ADDRESS_WINDOW_MS));
    yield* attemptLog.drain;

    assert.deepStrictEqual(yield* outcomesByAddress, {
      "192.0.2.3 missing_credential": ConnectionAttemptLog.ATTEMPTS_PER_ADDRESS_WINDOW,
      "192.0.2.3 suppressed 2 attempts": 1,
    });
  }).pipe(Effect.provide(layer)),
);

it.effect("returns at once and drops the overflow while the store is stuck", () =>
  Effect.gen(function* () {
    const writes: Array<string> = [];
    const attemptLog = yield* ConnectionAttemptLog.make.pipe(
      Effect.provide(
        Layer.mock(ConnectionAttempts.ConnectionAttemptsRepository)({
          record: (row) =>
            Effect.sync(() => writes.push(row.outcome)).pipe(Effect.andThen(Effect.never)),
        }),
      ),
    );

    for (let i = 0; i < 2_000; i++) {
      yield* attemptLog.record(requestFrom(`198.51.100.${i % 250}`), missing);
    }

    assert.deepStrictEqual(writes, ["missing_credential"]);
  }),
);
