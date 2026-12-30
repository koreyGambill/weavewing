import type { AuthServerProofRequest, AuthServerProofResult } from "@weave/contracts";
import {
  makeServerProof,
  SERVER_PROOF_VERSION,
  type ServerProofSessionState,
  verifyServerProofAsk,
} from "@weave/shared/serverProof";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as AuthSessions from "../persistence/AuthSessions.ts";
import { authClientAddressKey } from "./AuthAttemptBackoff.ts";
import * as PayloadSigner from "./PayloadSigner.ts";
import * as ServerSecretStore from "./ServerSecretStore.ts";
import { decodeSessionClaims, SESSION_SIGNING_SECRET_NAME } from "./SessionStore.ts";
import { base64UrlDecodeUtf8 } from "./utils.ts";

const NONCE_RANDOM_BYTES = 16;

const Question = Schema.Struct({
  versions: Schema.Array(Schema.Int).check(Schema.isMaxLength(16)),
  session: Schema.String.check(Schema.isPattern(/^[\w-]{1,4096}$/)),
  clientNonce: Schema.String.check(Schema.isPattern(/^[\w-]{43}$/)),
  check: Schema.String.check(Schema.isPattern(/^[\w-]{43}$/)),
});
type Question = typeof Question.Type;
const decodeQuestion = Schema.decodeUnknownEffect(Question);

/** Questions one address may ask within the window. Everyone on this machine shares one count. */
export const QUESTIONS_PER_WINDOW = 60;
export const QUESTION_WINDOW_MS = 60_000;
// Bounds memory. Addresses past this many share one count until open windows close.
const MAX_TRACKED_ADDRESSES = 10_000;
const OVERFLOW_ADDRESS = "*";

export class ServerProofRateLimitError extends Schema.TaggedError<ServerProofRateLimitError>()(
  "ServerProofRateLimitError",
  { retryAfterSeconds: Schema.Number },
) {
  override get message(): string {
    return `Too many questions from this address; retry in ${this.retryAfterSeconds} seconds.`;
  }
}

/** One answer for every question that is not accepted, whatever is wrong with it. */
export class ServerProofRefusedError extends Schema.TaggedError<ServerProofRefusedError>()(
  "ServerProofRefusedError",
  {},
) {
  override get message(): string {
    return "The question was not accepted.";
  }
}

export class ServerProofError extends Schema.TaggedError<ServerProofError>()("ServerProofError", {
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return "Failed to answer a server proof question.";
  }
}

/**
 * Proves to a client that this server issued the client's saved sign-in; see
 * `@weave/shared/serverProof`. Only a question made by a holder of the sign-in gets an answer.
 * Answering writes nothing, extends no session and never counts as a failed sign-in.
 */
export class ServerProofs extends Context.Service<
  ServerProofs,
  {
    readonly answer: (
      request: HttpServerRequest.HttpServerRequest,
      question: AuthServerProofRequest,
    ) => Effect.Effect<
      AuthServerProofResult,
      ServerProofRateLimitError | ServerProofRefusedError | ServerProofError
    >;
  }
>()("weave/auth/ServerProofs") {}

const make = Effect.gen(function* () {
  const random = yield* SecureRandom.SecureRandom;
  const environment = yield* ServerEnvironment.ServerEnvironmentIdentity;
  const environmentId = yield* environment.getEnvironmentId;
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const sessions = yield* AuthSessions.AuthSessionRepository;
  const signer = yield* PayloadSigner.fromSecret(
    yield* secrets.getOrCreateRandom(SESSION_SIGNING_SECRET_NAME, 32),
  );
  const nonceSigner = yield* PayloadSigner.fromSecret(yield* random.randomBytes(32));
  const windows = new Map<string, { readonly startedAt: number; asked: number }>();

  // Counts apart from failed sign-ins, so questions never hold off a sign-in.
  const admit = (request: HttpServerRequest.HttpServerRequest) =>
    Clock.monotonicTimeNanos.pipe(
      Effect.flatMap((nanos) => {
        const now = Number(nanos / 1_000_000n);
        const isOpen = (window: { readonly startedAt: number }) =>
          now - window.startedAt < QUESTION_WINDOW_MS;
        const known = authClientAddressKey(request) ?? "local";
        if (!windows.has(known) && windows.size >= MAX_TRACKED_ADDRESSES) {
          for (const [address, window] of windows) if (!isOpen(window)) windows.delete(address);
        }
        const address =
          windows.has(known) || windows.size < MAX_TRACKED_ADDRESSES ? known : OVERFLOW_ADDRESS;
        const window = windows.get(address);
        if (window === undefined || !isOpen(window)) {
          windows.set(address, { startedAt: now, asked: 1 });
          return Effect.void;
        }
        if (window.asked >= QUESTIONS_PER_WINDOW) {
          return Effect.fail(
            new ServerProofRateLimitError({
              retryAfterSeconds: Math.ceil((window.startedAt + QUESTION_WINDOW_MS - now) / 1_000),
            }),
          );
        }
        window.asked++;
        return Effect.void;
      }),
    );

  /**
   * A nonce this process can recognize as its own answer to one question without remembering it.
   * Its key lives as long as the process, so a restart ends every open exchange.
   */
  const makeNonce = Effect.fn("ServerProofs.makeNonce")(function* (question: Question) {
    const value = Base64Url.encode(yield* random.randomBytes(NONCE_RANDOM_BYTES));
    const issuedAt = String((yield* Clock.monotonicTimeNanos) / 1_000_000n);
    const signature = yield* nonceSigner.sign(
      JSON.stringify([value, issuedAt, question.session, question.clientNonce]),
    );
    return `${value}.${issuedAt}.${signature}`;
  });

  const answer: ServerProofs["Service"]["answer"] = Effect.fn("ServerProofs.answer")(
    function* (request, received) {
      yield* admit(request);
      const refused = new ServerProofRefusedError({});
      const question = yield* decodeQuestion(received).pipe(Effect.mapError(() => refused));
      if (!question.versions.includes(SERVER_PROOF_VERSION)) return yield* refused;
      const asked = {
        signature: Result.getOrThrow(Base64Url.decode(yield* signer.sign(question.session))),
        environmentId,
        description: question.session,
        clientNonce: question.clientNonce,
        offeredVersions: question.versions,
      };
      if (!verifyServerProofAsk({ ...asked, check: question.check })) return yield* refused;
      const claims = yield* Effect.try({
        try: () => base64UrlDecodeUtf8(question.session),
        catch: () => refused,
      }).pipe(
        Effect.flatMap(decodeSessionClaims),
        Effect.mapError(() => refused),
      );
      // A sign-in bound to a device key must not work without that key, so it is not proven here.
      if (claims.method !== "bearer-access-token" || claims.jkt !== undefined) {
        return yield* refused;
      }
      const row = yield* sessions
        .getById({ sessionId: claims.sid })
        .pipe(Effect.mapError((cause) => new ServerProofError({ cause })));
      const now = yield* DateTime.now;
      const state: ServerProofSessionState = Option.match(row, {
        onNone: () => "unknown",
        onSome: (session) =>
          session.revokedAt !== null
            ? "revoked"
            : session.expiresAt.epochMilliseconds <= now.epochMilliseconds
              ? "expired"
              : "active",
      });
      const serverNonce = yield* makeNonce(question).pipe(
        Effect.mapError((cause) => new ServerProofError({ cause })),
      );
      const version = SERVER_PROOF_VERSION;
      return {
        version,
        serverNonce,
        proof: makeServerProof({ ...asked, version, serverNonce }, state),
      };
    },
  );

  return ServerProofs.of({ answer });
});

export const layer = Layer.effect(ServerProofs, make).pipe(Layer.provide(AuthSessions.layer));
