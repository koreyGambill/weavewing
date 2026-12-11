import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";

import * as ConnectionAttemptLog from "./ConnectionAttemptLog.ts";
import { resolveAuthClientAddress } from "./utils.ts";

/** Failed credential attempts one address may make within the window before it must wait. */
export const FAILURES_BEFORE_BACKOFF = 5;
export const FAILURE_WINDOW_MS = 60_000;
/** The first wait; each further failure doubles it up to the maximum. */
const FIRST_BACKOFF_MS = 1_000;
export const MAX_BACKOFF_MS = 5 * 60_000;
/** An address with no failure for this long starts again from nothing. */
export const BACKOFF_RESET_MS = 10 * 60_000;
// Addresses beyond this many share one state, so a spray of addresses cannot grow memory.
const MAX_TRACKED_ADDRESSES = 10_000;
const OVERFLOW_ADDRESS = "*";

/** The address must wait this many seconds before presenting another credential. */
export class AuthAttemptBackoffError extends Schema.TaggedError<AuthAttemptBackoffError>()(
  "AuthAttemptBackoffError",
  { retryAfterSeconds: Schema.Number },
) {
  override get message(): string {
    return `Too many failed attempts from this address; retry in ${this.retryAfterSeconds} ${this.retryAfterSeconds === 1 ? "second" : "seconds"}.`;
  }
}

interface AddressState {
  /** Failure times inside the window, kept only until backoff starts. */
  recentFailures: Array<number>;
  /** Zero until the address first exceeds the threshold. */
  delayMs: number;
  blockedUntil: number;
  lastFailureAt: number;
}

/**
 * Slows repeated failed sign-in attempts per client address. Callers ask `check` before doing
 * credential work, report each rejected credential with `recordFailure`, and report a credential
 * exchange that succeeded with `recordSuccess`. A loopback peer with no forwarded header is this
 * machine (the desktop renderer, the CLI) and is never counted or refused.
 */
export class AuthAttemptBackoff extends Context.Service<
  AuthAttemptBackoff,
  {
    /** Fails, and records the refusal, while the request's address must wait. */
    readonly check: (
      request: HttpServerRequest.HttpServerRequest,
    ) => Effect.Effect<void, AuthAttemptBackoffError>;
    readonly recordFailure: (request: HttpServerRequest.HttpServerRequest) => Effect.Effect<void>;
    readonly recordSuccess: (request: HttpServerRequest.HttpServerRequest) => Effect.Effect<void>;
  }
>()("weave/auth/AuthAttemptBackoff") {}

const isExpired = (state: AddressState, now: number) =>
  now - state.lastFailureAt >= BACKOFF_RESET_MS;

/** @public */
export const make = Effect.gen(function* () {
  const attemptLog = yield* ConnectionAttemptLog.ConnectionAttemptLog;
  const states = new Map<string, AddressState>();

  const addressOf = (request: HttpServerRequest.HttpServerRequest) => {
    const resolved = resolveAuthClientAddress(request);
    return resolved.local ? undefined : (resolved.address ?? "unknown");
  };

  const current = (address: string, now: number) => {
    const key = states.has(address)
      ? address
      : states.size >= MAX_TRACKED_ADDRESSES
        ? OVERFLOW_ADDRESS
        : undefined;
    const state = key === undefined ? undefined : states.get(key);
    if (key !== undefined && state !== undefined && isExpired(state, now)) {
      states.delete(key);
      return undefined;
    }
    return state;
  };

  const slotFor = (address: string, now: number) => {
    if (states.has(address) || states.size < MAX_TRACKED_ADDRESSES) return address;
    for (const [key, state] of states) {
      if (isExpired(state, now)) states.delete(key);
    }
    return states.size < MAX_TRACKED_ADDRESSES ? address : OVERFLOW_ADDRESS;
  };

  const check: AuthAttemptBackoff["Service"]["check"] = Effect.fn("AuthAttemptBackoff.check")(
    function* (request) {
      const address = addressOf(request);
      if (address === undefined) return;
      const now = yield* Clock.currentTimeMillis;
      const state = current(address, now);
      if (state === undefined || now >= state.blockedUntil) return;
      const retryAfterSeconds = Math.ceil((state.blockedUntil - now) / 1_000);
      yield* attemptLog.record(request, {
        outcome: "backoff",
        status: 429,
        detail: `${retryAfterSeconds}s`,
      });
      return yield* new AuthAttemptBackoffError({ retryAfterSeconds });
    },
  );

  const recordFailure: AuthAttemptBackoff["Service"]["recordFailure"] = (request) =>
    Clock.currentTimeMillis.pipe(
      Effect.map((now) => {
        const address = addressOf(request);
        if (address === undefined) return;
        const slot = slotFor(address, now);
        const previous = states.get(slot);
        const state =
          previous === undefined || isExpired(previous, now)
            ? { recentFailures: [], delayMs: 0, blockedUntil: 0, lastFailureAt: now }
            : previous;
        state.lastFailureAt = now;
        if (state.delayMs > 0) {
          state.delayMs = Math.min(state.delayMs * 2, MAX_BACKOFF_MS);
          state.blockedUntil = now + state.delayMs;
        } else {
          state.recentFailures = [
            ...state.recentFailures.filter((at) => now - at < FAILURE_WINDOW_MS),
            now,
          ];
          if (state.recentFailures.length >= FAILURES_BEFORE_BACKOFF) {
            state.recentFailures = [];
            state.delayMs = FIRST_BACKOFF_MS;
            state.blockedUntil = now + FIRST_BACKOFF_MS;
          }
        }
        states.set(slot, state);
      }),
    );

  const recordSuccess: AuthAttemptBackoff["Service"]["recordSuccess"] = (request) =>
    Effect.sync(() => {
      const address = addressOf(request);
      if (address !== undefined) states.delete(address);
    });

  return AuthAttemptBackoff.of({ check, recordFailure, recordSuccess });
});

export const layer = Layer.effect(AuthAttemptBackoff, make).pipe(
  Layer.provideMerge(ConnectionAttemptLog.layer),
);
