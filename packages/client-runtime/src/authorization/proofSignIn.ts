import {
  CLIENT_CAPABILITIES_QUERY_PARAM,
  CLIENT_WIRE_REVISION,
  CLIENT_WIRE_REVISION_QUERY_PARAM,
} from "@weave/contracts";
import {
  makeServerProofUse,
  serverProofBody,
  type ServerProofAnswer,
  verifyServerProofGrant,
  withSocketProof,
} from "@weave/shared/serverProof";
import * as Clock from "effect/Clock";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { FetchHttpClient } from "effect/http";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";

import { CLIENT_WIRE_CAPABILITIES } from "../connection/compatibility.ts";
import {
  askServerProof,
  type SavedSignInReason,
  type ServerProofResult,
  type ServerProofSubject,
} from "../connection/serverProofs.ts";
import { environmentEndpointUrl } from "../environment/endpoint.ts";
import { executeEnvironmentHttpRequest, makeEnvironmentHttpApiGroupClient } from "../rpc/http.ts";

const REQUEST_TIMEOUT_MS = 10_000;
/** How long requests use the saved sign-in after a failed question, so none waits for another. */
const PAUSE_AFTER_FAILURE_MS = 60_000;
/** The part of a token's lifetime it is used for, so that a slow request still arrives in time. */
const USED_LIFETIME = 0.8;

export type RecordProofResult = (
  result: ServerProofResult,
  durationMs: number,
) => Effect.Effect<void>;

/** The saved sign-in has to do, and why. Nothing was sent yet that opens anything at the server. */
export class SavedSignInNeededError extends Schema.TaggedError<SavedSignInNeededError>()(
  "SavedSignInNeededError",
  { reason: Schema.declare((value): value is SavedSignInReason => typeof value === "string") },
) {
  override get message(): string {
    return `The saved sign-in is needed: ${this.reason}.`;
  }
}

/** So that the server names why it refused, also that a request needs a proof of its own. */
const declareCapabilities = HttpClientRequest.setUrlParam(
  CLIENT_CAPABILITIES_QUERY_PARAM,
  CLIENT_WIRE_CAPABILITIES,
);

const RefusedReason = Schema.fromJsonString(Schema.Struct({ reason: Schema.String }));
const decodeRefusedReason = Schema.decodeUnknownOption(RefusedReason);
/** Why the server refused the sign-in, when it did and said so. */
const refusedReason = (response: HttpClientResponse.HttpClientResponse) =>
  response.status === 401
    ? Effect.map(response.text, (text) =>
        Option.getOrUndefined(Option.map(decodeRefusedReason(text), ({ reason }) => reason)),
      )
    : Effect.undefined;

/** The body as it will be sent, or undefined for one that can only be read once. */
const bodyBytes = (request: HttpClientRequest.HttpClientRequest): Uint8Array | undefined =>
  request.body._tag === "Empty"
    ? new Uint8Array()
    : request.body._tag === "Uint8Array"
      ? request.body.body
      : undefined;

/** Reads the session an answer belongs to. It takes the one request the answer can open. */
export const readSessionByProof = Effect.fn("clientRuntime.authorization.readSessionByProof")(
  function* (httpBaseUrl: string, answer: ServerProofAnswer) {
    const url = environmentEndpointUrl(httpBaseUrl, "/api/auth/session");
    const { pathname, search } = new URL(url);
    const proof = makeServerProofUse(answer, {
      purpose: "request",
      method: "GET",
      target: `${pathname}${search}`,
      body: serverProofBody(new Uint8Array()),
    });
    const client = yield* makeEnvironmentHttpApiGroupClient(httpBaseUrl, "auth");
    return yield* executeEnvironmentHttpRequest(
      url,
      REQUEST_TIMEOUT_MS,
      client.session({ headers: { authorization: `WeaveProof ${proof}` } }),
    ).pipe(
      Effect.provideService(FetchHttpClient.RequestInit, {
        credentials: "omit",
        redirect: "error",
      }),
    );
  },
);

/**
 * Signs in at a server with proofs instead of sending the saved sign-in. `begin` runs before each
 * question, and what it gives hears how that question went. `sendingSavedSignIn` hears each time a
 * request goes on with the saved sign-in after all. Only for servers that announce `serverProofSignIn`: an older one ignores a proof and
 * may use a cookie sent beside it.
 */
export const makeProofSignIn = Effect.fn("clientRuntime.authorization.makeProofSignIn")(function* (
  subject: ServerProofSubject,
  begin: Effect.Effect<RecordProofResult>,
  sendingSavedSignIn: (reason: SavedSignInReason) => Effect.Effect<void>,
) {
  const httpClient = yield* HttpClient.HttpClient;
  const random = yield* SecureRandom.SecureRandom;
  const lock = yield* Semaphore.make(1);
  let token: { readonly accessToken: string; readonly until: number } | undefined;
  /** Requests that the current token did not open. The server decides, so no list is kept here. */
  const needProof = new Set<string>();
  let pausedUntil = 0;
  const now = Effect.map(Clock.monotonicTimeNanos, (nanos) => Number(nanos / 1_000_000n));

  const ask = Effect.gen(function* () {
    const record = yield* begin;
    const [duration, outcome] = yield* Effect.timed(askServerProof(subject));
    yield* record(outcome.result, Math.round(Duration.toMillis(duration)));
    if (outcome.result !== "proven")
      return yield* new SavedSignInNeededError({ reason: "question" });
    // Asking for a token with an ended session would only count as another failed sign-in.
    if (outcome.state !== "active") return yield* new SavedSignInNeededError({ reason: "ended" });
    return outcome.answer;
  }).pipe(
    Effect.provideService(HttpClient.HttpClient, httpClient),
    Effect.provideService(SecureRandom.SecureRandom, random),
  );

  const grantToken = Effect.fn("clientRuntime.authorization.grantProofToken")(
    function* (answer: ServerProofAnswer) {
      const record = yield* begin;
      const askedAt = yield* now;
      const client = yield* makeEnvironmentHttpApiGroupClient(subject.httpBaseUrl, "auth").pipe(
        Effect.provideService(
          HttpClient.HttpClient,
          HttpClient.mapRequest(httpClient, (request) =>
            HttpClientRequest.setUrlParam(
              declareCapabilities(request),
              CLIENT_WIRE_REVISION_QUERY_PARAM,
              String(CLIENT_WIRE_REVISION),
            ),
          ),
        ),
      );
      const granted = yield* executeEnvironmentHttpRequest(
        environmentEndpointUrl(subject.httpBaseUrl, "/api/auth/server-proof/token"),
        REQUEST_TIMEOUT_MS,
        client.serverProofToken({
          payload: { proof: makeServerProofUse(answer, { purpose: "token" }) },
        }),
      ).pipe(
        Effect.provideService(FetchHttpClient.RequestInit, {
          credentials: "omit",
          redirect: "error",
        }),
      );
      if (!verifyServerProofGrant(answer, granted)) {
        yield* record("mismatch", 0);
        return yield* new SavedSignInNeededError({ reason: "token" });
      }
      // Counted here from before the request, so this device's clock being wrong does not matter.
      const until = askedAt + granted.expiresInSeconds * 1_000 * USED_LIFETIME;
      token = { accessToken: granted.accessToken, until };
      // An ended token opens nothing, so what it did not open says little about the next one.
      needProof.clear();
      return granted.accessToken;
    },
    Effect.mapError(() => new SavedSignInNeededError({ reason: "token" })),
  );

  /** `authorize`, unless it failed a short while ago. */
  const unlessPaused = Effect.fn("clientRuntime.authorization.unlessPaused")(function* <A>(
    authorize: Effect.Effect<A, SavedSignInNeededError>,
  ) {
    if ((yield* now) < pausedUntil) return yield* new SavedSignInNeededError({ reason: "pause" });
    return yield* Effect.tapError(authorize, () =>
      Effect.map(now, (failedAt) => {
        pausedUntil = failedAt + PAUSE_AFTER_FAILURE_MS;
      }),
    );
  });

  /** The current token, or a new one. Requests that start together share one renewal. */
  const accessToken = lock.withPermits(1)(
    Effect.gen(function* () {
      return token !== undefined && token.until > (yield* now)
        ? token.accessToken
        : yield* unlessPaused(Effect.flatMap(ask, grantToken));
    }),
  );

  const executeWith = (client: HttpClient.HttpClient) =>
    Effect.fn("clientRuntime.authorization.executeWithProof")(
      function* (original: HttpClientRequest.HttpClientRequest) {
        // Before signing, which covers the query.
        const request = declareCapabilities(original);
        const authorize = (authorization: string) =>
          client.execute(HttpClientRequest.setHeader(request, "authorization", authorization));
        const url = HttpClientRequest.toUrl(request);
        if (Option.isNone(url)) return yield* new SavedSignInNeededError({ reason: "unprovable" });

        const place = `${request.method} ${url.value.pathname}`;
        if (!needProof.has(place)) {
          const response = yield* authorize(`WeaveAccess ${yield* accessToken}`);
          if ((yield* refusedReason(response)) !== "proof_required") return response;
          needProof.add(place);
        }

        const bytes = bodyBytes(request);
        if (bytes === undefined) return yield* new SavedSignInNeededError({ reason: "unprovable" });
        const use = {
          purpose: "request",
          method: request.method,
          target: `${url.value.pathname}${url.value.search}`,
          body: serverProofBody(bytes),
        } as const;
        // `stale_proof` comes before the route saw the request, for example because the server
        // restarted since it answered. A new question settles that.
        for (let asked = 0; asked < 2; asked++) {
          const proof = makeServerProofUse(yield* unlessPaused(ask), use);
          const response = yield* authorize(`WeaveProof ${proof}`);
          if ((yield* refusedReason(response)) !== "stale_proof") return response;
        }
        return yield* new SavedSignInNeededError({ reason: "stale" });
      },
      // Checks are only recorded so far, so whatever a proof does not open goes on as it always did.
      (effect, original) =>
        Effect.catchTags(effect, {
          SavedSignInNeededError: ({ reason }) =>
            Effect.andThen(
              sendingSavedSignIn(reason),
              client.execute(
                HttpClientRequest.setHeader(original, "authorization", `Bearer ${subject.token}`),
              ),
            ),
        }),
    );

  return {
    /**
     * Asks once for both the first token and the socket. The returned function adds the proof to the
     * socket's final address: use it once, right before opening it.
     */
    connect: Effect.gen(function* () {
      const answer = yield* ask;
      yield* lock.withPermits(1)(grantToken(answer));
      return (address: string) => withSocketProof(address, "rpc", answer);
    }),
    /** Signs in what `client` sends to this server. */
    withSignIn: (client: HttpClient.HttpClient): HttpClient.HttpClient => {
      const execute = executeWith(client);
      return HttpClient.makeWith(
        (request: Effect.Effect<HttpClientRequest.HttpClientRequest>) =>
          Effect.flatMap(request, execute),
        Effect.succeed,
      );
    },
  };
});
