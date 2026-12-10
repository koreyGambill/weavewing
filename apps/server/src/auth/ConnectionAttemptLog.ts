import { makeDrainableWorker } from "@weave/shared/DrainableWorker";
import type {
  ServerListConnectionAttemptsInput,
  ServerListConnectionAttemptsResult,
} from "@weave/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";

import * as ConnectionAttempts from "../persistence/ConnectionAttempts.ts";
import { type ConnectionAttemptOutcome, connectionAttemptRecord } from "./connectionAttempts.ts";

/** Rows each client address may write per window before the rest are counted, not stored. */
export const ATTEMPTS_PER_ADDRESS_WINDOW = 30;
export const ADDRESS_WINDOW_MS = 60_000;
// Writes beyond this many waiting are dropped so a flood never holds memory or delays a response.
const MAX_QUEUED_ATTEMPTS = 1_000;
// Addresses beyond this many open windows share one window, so the tracker stays bounded.
const MAX_TRACKED_ADDRESSES = 10_000;
const OVERFLOW_ADDRESS = "*";

interface AddressWindow {
  readonly startedAt: number;
  written: number;
  suppressed: number;
  last: ConnectionAttempts.ConnectionAttemptRecord;
}

export class ConnectionAttemptLog extends Context.Service<
  ConnectionAttemptLog,
  {
    /** Queues one attempt and returns at once; recording never fails or delays the response. */
    readonly record: (
      request: HttpServerRequest.HttpServerRequest,
      attempt: ConnectionAttemptOutcome,
    ) => Effect.Effect<void>;
    readonly listRecent: (
      input: ServerListConnectionAttemptsInput,
    ) => Effect.Effect<
      ServerListConnectionAttemptsResult,
      ConnectionAttempts.ConnectionAttemptsRepositoryError
    >;
    /** Writes the count of every closed window's suppressed attempts, then waits for the queue. */
    readonly drain: Effect.Effect<void>;
  }
>()("weave/auth/ConnectionAttemptLog") {}

const suppressedRecord = (window: AddressWindow): ConnectionAttempts.ConnectionAttemptRecord => ({
  ...window.last,
  outcome: "suppressed",
  detail: `${window.suppressed} attempts`,
  sessionId: null,
});

/** @public */
export const make = Effect.gen(function* () {
  const repository = yield* ConnectionAttempts.ConnectionAttemptsRepository;
  const windows = new Map<string, AddressWindow>();
  let queued = 0;
  const writer = yield* makeDrainableWorker((row: ConnectionAttempts.ConnectionAttemptRecord) =>
    repository.record(row).pipe(Effect.ensuring(Effect.sync(() => queued--))),
  );

  const enqueue = (rows: ReadonlyArray<ConnectionAttempts.ConnectionAttemptRecord>) =>
    Effect.forEach(
      rows,
      (row) =>
        queued >= MAX_QUEUED_ATTEMPTS
          ? Effect.void
          : Effect.sync(() => queued++).pipe(Effect.andThen(writer.enqueue(row))),
      { discard: true },
    );

  const closeWindows = (now: number) => {
    const flushed: Array<ConnectionAttempts.ConnectionAttemptRecord> = [];
    for (const [address, window] of windows) {
      if (now - window.startedAt < ADDRESS_WINDOW_MS) continue;
      if (window.suppressed > 0) flushed.push(suppressedRecord(window));
      windows.delete(address);
    }
    return flushed;
  };

  // Returns the rows to write: the attempt while its address is under the limit, and the count of
  // the previous window's suppressed attempts once that window has closed.
  const admit = (row: ConnectionAttempts.ConnectionAttemptRecord, now: number) => {
    const flushed = windows.size >= MAX_TRACKED_ADDRESSES ? closeWindows(now) : [];
    const known = row.clientAddress ?? "unknown";
    const address =
      windows.has(known) || windows.size < MAX_TRACKED_ADDRESSES ? known : OVERFLOW_ADDRESS;
    const window = windows.get(address);
    if (window !== undefined && now - window.startedAt < ADDRESS_WINDOW_MS) {
      window.last = row;
      if (window.written >= ATTEMPTS_PER_ADDRESS_WINDOW) {
        window.suppressed++;
        return flushed;
      }
      window.written++;
      return [...flushed, row];
    }
    if (window !== undefined && window.suppressed > 0) flushed.push(suppressedRecord(window));
    windows.set(address, { startedAt: now, written: 1, suppressed: 0, last: row });
    return [...flushed, row];
  };

  const record: ConnectionAttemptLog["Service"]["record"] = Effect.fn(
    "ConnectionAttemptLog.record",
  )(
    function* (request, attempt) {
      const now = yield* Clock.currentTimeMillis;
      const row = connectionAttemptRecord(request, attempt, DateTime.makeUnsafe(now));
      yield* enqueue(admit(row, now));
    },
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not record a connection attempt.", { cause }),
    ),
  );

  const flushClosedWindows = Clock.currentTimeMillis.pipe(
    Effect.flatMap((now) => enqueue(closeWindows(now))),
  );

  const drain = Effect.andThen(flushClosedWindows, writer.drain);

  // Reads include attempts still queued, so a caller sees the attempt that brought it here.
  const listRecent: ConnectionAttemptLog["Service"]["listRecent"] = Effect.fn(
    "ConnectionAttemptLog.listRecent",
  )(function* (input) {
    yield* drain;
    return yield* repository.listRecent(input);
  });

  return ConnectionAttemptLog.of({ record, listRecent, drain });
});

export const layer = Layer.effect(ConnectionAttemptLog, make).pipe(
  Layer.provide(ConnectionAttempts.layer),
);
