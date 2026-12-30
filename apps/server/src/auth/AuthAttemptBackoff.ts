import * as NodeNet from "node:net";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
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
// Bounds memory. Once this many addresses are tracked, a new one is neither counted nor refused
// until stale entries age out: failing open keeps a spray of addresses from locking out everyone.
export const MAX_TRACKED_ADDRESSES = 10_000;
/**
 * Rejected credentials all remote peers together may present within the window before each further
 * rejection is answered with a wait. It applies only after a credential fails, so a valid one
 * always passes, and it catches a spray of addresses the per-address limit never sees twice.
 */
export const REMOTE_FAILURES_BEFORE_CEILING = 60;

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
  /** Reserved attempts whose credential is still being checked. */
  inFlight: number;
}

/**
 * Slows repeated failed sign-in attempts per client address, under a ceiling shared by every remote
 * peer. Callers ask `check` before doing credential work, report each rejected credential with
 * `recordFailure`, and report a credential exchange that succeeded with `recordSuccess`. A local
 * peer (see `resolveAuthClientAddress`) is this machine and is never counted or refused.
 */
export class AuthAttemptBackoff extends Context.Service<
  AuthAttemptBackoff,
  {
    /** Fails, and records the refusal, while the request's address must wait. */
    readonly check: (
      request: HttpServerRequest.HttpServerRequest,
    ) => Effect.Effect<void, AuthAttemptBackoffError>;
    /**
     * `check`, and also counts this attempt as in flight until the scope closes, refusing once
     * in-flight attempts plus recent failures would reach the threshold. Use before an exchange.
     */
    readonly reserve: (
      request: HttpServerRequest.HttpServerRequest,
    ) => Effect.Effect<void, AuthAttemptBackoffError, Scope.Scope>;
    /**
     * Counts a rejected credential. Fails, and records the refusal, once remote peers together
     * have passed the ceiling, so the caller answers with a wait instead of the rejection.
     */
    readonly recordFailure: (
      request: HttpServerRequest.HttpServerRequest,
    ) => Effect.Effect<void, AuthAttemptBackoffError>;
    /**
     * `recordFailure` for the shared ceiling alone, for a rejection that must never hold off its
     * address, such as a stale cookie on the signed-in probe that loads before re-pairing.
     */
    readonly recordRemoteFailure: (
      request: HttpServerRequest.HttpServerRequest,
    ) => Effect.Effect<void, AuthAttemptBackoffError>;
    readonly recordSuccess: (request: HttpServerRequest.HttpServerRequest) => Effect.Effect<void>;
  }
>()("weave/auth/AuthAttemptBackoff") {}

// Tailscale gives each device its own address inside this /48, so a /64 there can span devices.
const TAILNET_IPV6_PREFIX = ["fd7a", "115c", "a1e0"];

/** The first four hextets of an IPv6 address, expanding `::`. */
const ipv6Prefix64 = (address: string) => {
  const [head = "", tail] = address.split("::");
  const groups = head === "" ? [] : head.split(":");
  if (tail !== undefined && groups.length < 4) {
    const tailGroups = tail === "" ? [] : tail.split(":");
    const tailHextets = tailGroups.reduce((n, group) => n + (group.includes(".") ? 2 : 1), 0);
    groups.push(
      ...Array.from({ length: 8 - groups.length - tailHextets }, () => "0"),
      ...tailGroups,
    );
  }
  return groups.slice(0, 4).map((group) => group.replace(/^0+(?=.)/, ""));
};

/**
 * One client usually holds a whole IPv6 /64, so the limit keys on it; inside the tailnet range
 * each address is its own device. IPv4 addresses key as they are.
 */
const limiterKey = (address: string) => {
  const lower = address.toLowerCase();
  if (!NodeNet.isIPv6(lower)) return lower;
  const prefix = ipv6Prefix64(lower);
  return TAILNET_IPV6_PREFIX.every((hextet, index) => prefix[index] === hextet)
    ? lower
    : `${prefix.join(":")}::/64`;
};

/** The address a request counts toward, or undefined for a local peer, which is this machine. */
export const authClientAddressKey = (request: HttpServerRequest.HttpServerRequest) => {
  const resolved = resolveAuthClientAddress(request);
  return resolved.local
    ? undefined
    : resolved.address === undefined
      ? "unknown"
      : limiterKey(resolved.address);
};

const isExpired = (state: AddressState, now: number) =>
  state.inFlight === 0 && now - state.lastFailureAt >= BACKOFF_RESET_MS;

const freshState = (now: number, inFlight = 0): AddressState => ({
  recentFailures: [],
  delayMs: 0,
  blockedUntil: 0,
  lastFailureAt: now,
  inFlight,
});

/** @public */
export const make = Effect.gen(function* () {
  const attemptLog = yield* ConnectionAttemptLog.ConnectionAttemptLog;
  const states = new Map<string, AddressState>();
  // Times of recent remote failures, never longer than the ceiling.
  let remoteFailures: Array<number> = [];

  const current = (address: string, now: number) => {
    const state = states.get(address);
    if (state !== undefined && isExpired(state, now)) {
      states.delete(address);
      return undefined;
    }
    return state;
  };

  /** Whether the address has, or can get, an entry. */
  const trackable = (address: string, now: number) => {
    if (states.has(address) || states.size < MAX_TRACKED_ADDRESSES) return true;
    for (const [key, state] of states) {
      if (isExpired(state, now)) states.delete(key);
    }
    return states.size < MAX_TRACKED_ADDRESSES;
  };

  const check: AuthAttemptBackoff["Service"]["check"] = Effect.fn("AuthAttemptBackoff.check")(
    function* (request) {
      const address = authClientAddressKey(request);
      if (address === undefined) return;
      const now = yield* Clock.currentTimeMillis;
      const state = current(address, now);
      if (state === undefined || now >= state.blockedUntil) return;
      return yield* refuse(request, Math.ceil((state.blockedUntil - now) / 1_000));
    },
  );

  const refuse = (request: HttpServerRequest.HttpServerRequest, retryAfterSeconds: number) =>
    attemptLog
      .record(request, { outcome: "backoff", status: 429, detail: `${retryAfterSeconds}s` })
      .pipe(Effect.andThen(Effect.fail(new AuthAttemptBackoffError({ retryAfterSeconds }))));

  const reserve: AuthAttemptBackoff["Service"]["reserve"] = Effect.fn("AuthAttemptBackoff.reserve")(
    function* (request) {
      yield* check(request);
      const address = authClientAddressKey(request);
      const now = yield* Clock.currentTimeMillis;
      if (address === undefined || !trackable(address, now)) return;
      const state = current(address, now) ?? freshState(now);
      // Once backing off, every failure doubles the wait, so only one attempt may be in flight.
      const allowed =
        state.delayMs > 0
          ? 1
          : FAILURES_BEFORE_BACKOFF -
            state.recentFailures.filter((at) => now - at < FAILURE_WINDOW_MS).length;
      if (state.inFlight >= allowed)
        return yield* refuse(request, Math.ceil(FIRST_BACKOFF_MS / 1_000));
      state.inFlight++;
      states.set(address, state);
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          const held = states.get(address);
          if (held !== undefined) held.inFlight = Math.max(0, held.inFlight - 1);
        }),
      );
    },
  );

  const countAddressFailure = (address: string, now: number) => {
    if (!trackable(address, now)) return;
    const previous = states.get(address);
    const state = previous === undefined || isExpired(previous, now) ? freshState(now) : previous;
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
    states.set(address, state);
  };

  /** Seconds until remote peers fall back under the ceiling, or undefined when they are under it. */
  const countRemoteFailure = (now: number) => {
    remoteFailures = remoteFailures.filter((at) => now - at < FAILURE_WINDOW_MS);
    if (remoteFailures.length < REMOTE_FAILURES_BEFORE_CEILING) {
      remoteFailures.push(now);
      return undefined;
    }
    return Math.ceil(((remoteFailures[0] ?? now) + FAILURE_WINDOW_MS - now) / 1_000);
  };

  const recordRemoteFailure: AuthAttemptBackoff["Service"]["recordRemoteFailure"] = Effect.fn(
    "AuthAttemptBackoff.recordRemoteFailure",
  )(function* (request) {
    if (authClientAddressKey(request) === undefined) return;
    const retryAfterSeconds = countRemoteFailure(yield* Clock.currentTimeMillis);
    if (retryAfterSeconds !== undefined) return yield* refuse(request, retryAfterSeconds);
  });

  const recordFailure: AuthAttemptBackoff["Service"]["recordFailure"] = Effect.fn(
    "AuthAttemptBackoff.recordFailure",
  )(function* (request) {
    const address = authClientAddressKey(request);
    if (address === undefined) return;
    countAddressFailure(address, yield* Clock.currentTimeMillis);
    return yield* recordRemoteFailure(request);
  });

  const recordSuccess: AuthAttemptBackoff["Service"]["recordSuccess"] = (request) =>
    Effect.sync(() => {
      const address = authClientAddressKey(request);
      const state = address === undefined ? undefined : states.get(address);
      if (address === undefined || state === undefined) return;
      // Other attempts may still be in flight; keep their count and forget only the failures.
      if (state.inFlight > 0) states.set(address, freshState(state.lastFailureAt, state.inFlight));
      else states.delete(address);
    });

  return AuthAttemptBackoff.of({
    check,
    reserve,
    recordFailure,
    recordRemoteFailure,
    recordSuccess,
  });
});

export const layer = Layer.effect(AuthAttemptBackoff, make).pipe(
  Layer.provideMerge(ConnectionAttemptLog.layer),
);
