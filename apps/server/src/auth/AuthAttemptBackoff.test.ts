import * as NodeServices from "@effect/platform-node/NodeServices";
import type * as NodeNet from "node:net";
import { assert, it } from "@effect/vitest";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as TestClock from "effect/testing/TestClock";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as AuthAttemptBackoff from "./AuthAttemptBackoff.ts";
import * as ConnectionAttemptLog from "./ConnectionAttemptLog.ts";
import { markRemotePeerSocket } from "./utils.ts";

const layer = AuthAttemptBackoff.layer.pipe(
  Layer.provideMerge(SqlitePersistence.layerMemory),
  Layer.provideMerge(NodeServices.layer),
);

const requestFrom = (remoteAddress: string, headers: Record<string, string> = {}) =>
  ({
    method: "POST",
    url: "/oauth/token",
    headers,
    source: { remoteAddress },
  }) as unknown as HttpServerRequest.HttpServerRequest;

/** A request on a loopback connection that a tunnel's listener marked as a remote peer's. */
const tunnelRequestFrom = (
  peer: { readonly address?: string },
  headers: Record<string, string> = {},
) => {
  const socket = { remoteAddress: "127.0.0.1" } as NodeNet.Socket;
  markRemotePeerSocket(socket, peer);
  return {
    method: "POST",
    url: "/oauth/token",
    headers,
    source: { socket },
  } as unknown as HttpServerRequest.HttpServerRequest;
};

/** Seconds the shared ceiling holds off this rejection, or 0 when it is answered at once. */
const rejectOnce = (request: HttpServerRequest.HttpServerRequest) =>
  Effect.gen(function* () {
    const backoff = yield* AuthAttemptBackoff.AuthAttemptBackoff;
    return yield* backoff.recordFailure(request).pipe(
      Effect.as(0),
      Effect.catchTags({
        AuthAttemptBackoffError: (error) => Effect.succeed(error.retryAfterSeconds),
      }),
    );
  });

const failTimes = (request: HttpServerRequest.HttpServerRequest, times: number) =>
  Effect.gen(function* () {
    for (let i = 0; i < times; i++) yield* rejectOnce(request);
  });

/** Seconds the address must still wait, or 0 when it may try now. */
const retryAfter = (request: HttpServerRequest.HttpServerRequest) =>
  Effect.gen(function* () {
    const backoff = yield* AuthAttemptBackoff.AuthAttemptBackoff;
    return yield* backoff.check(request).pipe(
      Effect.as(0),
      Effect.catchTags({
        AuthAttemptBackoffError: (error) => Effect.succeed(error.retryAfterSeconds),
      }),
    );
  });

const waitOut = (seconds: number) => TestClock.adjust(Duration.seconds(seconds));

it.effect("lets an address fail below the threshold, then holds it off for a second", () =>
  Effect.gen(function* () {
    const client = requestFrom("192.0.2.10");
    yield* failTimes(client, AuthAttemptBackoff.FAILURES_BEFORE_BACKOFF - 1);
    assert.strictEqual(yield* retryAfter(client), 0);

    yield* failTimes(client, 1);
    assert.strictEqual(yield* retryAfter(client), 1);

    yield* waitOut(1);
    assert.strictEqual(yield* retryAfter(client), 0);
  }).pipe(Effect.provide(layer)),
);

it.effect("counts only failures inside the window toward the threshold", () =>
  Effect.gen(function* () {
    const client = requestFrom("192.0.2.11");
    yield* failTimes(client, AuthAttemptBackoff.FAILURES_BEFORE_BACKOFF - 1);
    yield* TestClock.adjust(Duration.millis(AuthAttemptBackoff.FAILURE_WINDOW_MS));
    yield* failTimes(client, 1);
    assert.strictEqual(yield* retryAfter(client), 0);
  }).pipe(Effect.provide(layer)),
);

it.effect("doubles the wait on each further failure up to five minutes", () =>
  Effect.gen(function* () {
    const client = requestFrom("192.0.2.12");
    yield* failTimes(client, AuthAttemptBackoff.FAILURES_BEFORE_BACKOFF);
    const waits: Array<number> = [];
    for (let i = 0; i < 11; i++) {
      const wait = yield* retryAfter(client);
      waits.push(wait);
      yield* waitOut(wait);
      yield* failTimes(client, 1);
    }
    assert.deepStrictEqual(waits, [1, 2, 4, 8, 16, 32, 64, 128, 256, 300, 300]);
    assert.strictEqual(AuthAttemptBackoff.MAX_BACKOFF_MS, 300_000);
  }).pipe(Effect.provide(layer)),
);

it.effect("forgets an address after ten minutes without a failure", () =>
  Effect.gen(function* () {
    const client = requestFrom("192.0.2.13");
    yield* failTimes(client, AuthAttemptBackoff.FAILURES_BEFORE_BACKOFF + 3);
    assert.strictEqual(yield* retryAfter(client), 8);

    yield* TestClock.adjust(Duration.millis(AuthAttemptBackoff.BACKOFF_RESET_MS));
    assert.strictEqual(yield* retryAfter(client), 0);
    yield* failTimes(client, AuthAttemptBackoff.FAILURES_BEFORE_BACKOFF - 1);
    assert.strictEqual(yield* retryAfter(client), 0);
  }).pipe(Effect.provide(layer)),
);

it.effect("starts an address over after it signs in", () =>
  Effect.gen(function* () {
    const backoff = yield* AuthAttemptBackoff.AuthAttemptBackoff;
    const client = requestFrom("192.0.2.14");
    yield* failTimes(client, AuthAttemptBackoff.FAILURES_BEFORE_BACKOFF + 2);
    yield* waitOut(yield* retryAfter(client));

    yield* backoff.recordSuccess(client);
    yield* failTimes(client, 1);
    assert.strictEqual(yield* retryAfter(client), 0);
  }).pipe(Effect.provide(layer)),
);

it.effect("holds off only the failing address", () =>
  Effect.gen(function* () {
    yield* failTimes(requestFrom("192.0.2.15"), AuthAttemptBackoff.FAILURES_BEFORE_BACKOFF);
    assert.strictEqual(yield* retryAfter(requestFrom("192.0.2.15")), 1);
    assert.strictEqual(yield* retryAfter(requestFrom("192.0.2.16")), 0);
  }).pipe(Effect.provide(layer)),
);

it.effect("keys a proxied request by its forwarded client, and exempts this machine", () =>
  Effect.gen(function* () {
    const local = requestFrom("127.0.0.1");
    yield* failTimes(local, AuthAttemptBackoff.FAILURES_BEFORE_BACKOFF * 3);
    assert.strictEqual(yield* retryAfter(local), 0);

    const proxied = requestFrom("127.0.0.1", { "x-forwarded-for": "198.51.100.7" });
    yield* failTimes(proxied, AuthAttemptBackoff.FAILURES_BEFORE_BACKOFF);
    assert.strictEqual(yield* retryAfter(proxied), 1);
    assert.strictEqual(yield* retryAfter(requestFrom("198.51.100.7")), 1);
    assert.strictEqual(
      yield* retryAfter(requestFrom("127.0.0.1", { "x-forwarded-for": "198.51.100.8" })),
      0,
    );
    assert.strictEqual(yield* retryAfter(local), 0);
  }).pipe(Effect.provide(layer)),
);

it.effect("records each refusal as a backoff attempt with the wait", () =>
  Effect.gen(function* () {
    const client = requestFrom("192.0.2.17", { authorization: "Bearer not-a-real-token" });
    yield* failTimes(client, AuthAttemptBackoff.FAILURES_BEFORE_BACKOFF);
    yield* retryAfter(client);

    const attemptLog = yield* ConnectionAttemptLog.ConnectionAttemptLog;
    const { attempts } = yield* attemptLog.listRecent({});
    assert.deepStrictEqual(
      attempts.map(({ outcome, status, detail, clientAddress }) => ({
        outcome,
        status,
        detail,
        clientAddress,
      })),
      [{ outcome: "backoff", status: 429, detail: "1s", clientAddress: "192.0.2.17" }],
    );
    assert.notInclude(JSON.stringify(attempts), "not-a-real-token");
  }).pipe(Effect.provide(layer)),
);

it.effect("fails open for new addresses once the table is full, until stale ones age out", () =>
  Effect.gen(function* () {
    const sprayed = (i: number) =>
      requestFrom(`10.${(i >> 16) & 255}.${(i >> 8) & 255}.${i & 255}`);
    for (let i = 0; i < AuthAttemptBackoff.MAX_TRACKED_ADDRESSES; i++) {
      yield* failTimes(sprayed(i), 1);
    }
    yield* failTimes(requestFrom("203.0.113.1"), AuthAttemptBackoff.FAILURES_BEFORE_BACKOFF);
    assert.strictEqual(yield* retryAfter(requestFrom("203.0.113.1")), 0);
    assert.strictEqual(yield* retryAfter(requestFrom("203.0.113.2")), 0);

    yield* TestClock.adjust(Duration.millis(AuthAttemptBackoff.BACKOFF_RESET_MS));
    yield* failTimes(requestFrom("203.0.113.3"), AuthAttemptBackoff.FAILURES_BEFORE_BACKOFF);
    assert.strictEqual(yield* retryAfter(requestFrom("203.0.113.3")), 1);
  }).pipe(Effect.provide(layer)),
);

it.effect("keys IPv6 by its /64, except inside the tailnet range", () =>
  Effect.gen(function* () {
    yield* failTimes(requestFrom("2001:db8:1:2::1"), AuthAttemptBackoff.FAILURES_BEFORE_BACKOFF);
    assert.strictEqual(yield* retryAfter(requestFrom("2001:db8:1:2:abcd:0:0:9")), 1);
    assert.strictEqual(yield* retryAfter(requestFrom("2001:db8:1:3::1")), 0);

    yield* failTimes(
      requestFrom("fd7a:115c:a1e0:ab12:4843:cd96:6258:b240"),
      AuthAttemptBackoff.FAILURES_BEFORE_BACKOFF,
    );
    assert.strictEqual(
      yield* retryAfter(requestFrom("fd7a:115c:a1e0:ab12:4843:cd96:6258:b241")),
      0,
    );

    yield* failTimes(
      requestFrom("::ffff:198.51.100.9"),
      AuthAttemptBackoff.FAILURES_BEFORE_BACKOFF,
    );
    assert.strictEqual(yield* retryAfter(requestFrom("198.51.100.9")), 1);
    assert.strictEqual(yield* retryAfter(requestFrom("198.51.100.10")), 0);
  }).pipe(Effect.provide(layer)),
);

it.effect("counts attempts still in flight, so a parallel burst cannot pass the threshold", () =>
  Effect.gen(function* () {
    const backoff = yield* AuthAttemptBackoff.AuthAttemptBackoff;
    const client = requestFrom("192.0.2.30");
    const reserved = (request: HttpServerRequest.HttpServerRequest) =>
      backoff.reserve(request).pipe(
        Effect.as(0),
        Effect.catchTags({
          AuthAttemptBackoffError: (error) => Effect.succeed(error.retryAfterSeconds),
        }),
      );

    const burst = yield* Effect.scoped(
      Effect.gen(function* () {
        const waits: Array<number> = [];
        for (let i = 0; i <= AuthAttemptBackoff.FAILURES_BEFORE_BACKOFF; i++) {
          waits.push(yield* reserved(client));
        }
        return waits;
      }),
    );
    assert.deepStrictEqual(burst, [0, 0, 0, 0, 0, 1]);

    yield* failTimes(client, AuthAttemptBackoff.FAILURES_BEFORE_BACKOFF - 1);
    const afterFailures = yield* Effect.scoped(Effect.all([reserved(client), reserved(client)]));
    assert.deepStrictEqual(afterFailures, [0, 1]);
    assert.strictEqual(yield* Effect.scoped(reserved(client)), 0);
  }).pipe(Effect.provide(layer)),
);

it.effect(
  "answers rejections past the remote ceiling with a wait while valid credentials pass",
  () =>
    Effect.gen(function* () {
      const backoff = yield* AuthAttemptBackoff.AuthAttemptBackoff;
      const sprayed = (i: number) => requestFrom(`198.18.${i >> 8}.${i & 255}`);
      const waits: Array<number> = [];
      for (let i = 0; i <= AuthAttemptBackoff.REMOTE_FAILURES_BEFORE_CEILING; i++) {
        waits.push(yield* rejectOnce(sprayed(i)));
      }
      assert.deepStrictEqual(waits, [
        ...Array.from({ length: AuthAttemptBackoff.REMOTE_FAILURES_BEFORE_CEILING }, () => 0),
        60,
      ]);

      // A credential is checked before the ceiling applies, so a new peer still gets to present one.
      const owner = requestFrom("198.18.200.1");
      yield* Effect.scoped(backoff.reserve(owner));
      yield* backoff.recordSuccess(owner);
      assert.strictEqual(yield* retryAfter(owner), 0);

      assert.strictEqual(yield* rejectOnce(requestFrom("127.0.0.1")), 0);
      assert.strictEqual(yield* rejectOnce(tunnelRequestFrom({ address: "100.64.0.9" })), 60);

      yield* TestClock.adjust(Duration.millis(AuthAttemptBackoff.FAILURE_WINDOW_MS));
      assert.strictEqual(yield* rejectOnce(sprayed(0)), 0);
    }).pipe(Effect.provide(layer)),
);

it.effect("limits a tunnel's loopback peers as remote, by the address its listener verified", () =>
  Effect.gen(function* () {
    // The peer wrote this header itself, so it must not pick the peer's bucket.
    const spoofing = tunnelRequestFrom({}, { "x-forwarded-for": "203.0.113.50" });
    yield* failTimes(spoofing, AuthAttemptBackoff.FAILURES_BEFORE_BACKOFF);
    assert.strictEqual(yield* retryAfter(tunnelRequestFrom({})), 1);
    assert.strictEqual(yield* retryAfter(requestFrom("203.0.113.50")), 0);
    assert.strictEqual(yield* retryAfter(requestFrom("127.0.0.1")), 0);

    yield* failTimes(
      tunnelRequestFrom({ address: "100.64.0.7" }),
      AuthAttemptBackoff.FAILURES_BEFORE_BACKOFF,
    );
    assert.strictEqual(yield* retryAfter(tunnelRequestFrom({ address: "100.64.0.7" })), 1);
    assert.strictEqual(yield* retryAfter(tunnelRequestFrom({ address: "100.64.0.8" })), 0);
  }).pipe(Effect.provide(layer)),
);
