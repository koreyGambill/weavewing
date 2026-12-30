import type { AuthServerProofRequest, AuthServerProofResult } from "@weave/contracts";
import {
  makeServerProof,
  makeServerProofGrantCheck,
  SERVER_PROOF_VERSION,
  readServerProofUse,
  type ServerProofBody,
  type ServerProofGrant,
  type ServerProofSessionState,
  type ServerProofUse,
  verifyServerProofAsk,
  verifyServerProofUse,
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

/** Refused questions one address may ask within the window. This machine shares one count. */
export const REFUSALS_PER_WINDOW = 60;
/**
 * Questions about one sign-in within the window. Only its holder can use this count up, so nobody
 * else can hold off a sign-in that waits for an answer.
 */
export const QUESTIONS_PER_SIGN_IN = 240;
export const QUESTION_WINDOW_MS = 60_000;
// Bounds memory. Keys past this many share one count until open windows close.
const MAX_TRACKED_KEYS = 10_000;
const OVERFLOW_KEY = "*";

export class ServerProofRateLimitError extends Schema.TaggedError<ServerProofRateLimitError>()(
  "ServerProofRateLimitError",
  { retryAfterSeconds: Schema.Number },
) {
  override get message(): string {
    return `Too many questions from this address; retry in ${this.retryAfterSeconds} seconds.`;
  }
}

/** What a proof is used for. A request's body is known only once the proof has been read. */
export type RedeemedUse =
  | Exclude<ServerProofUse, { readonly purpose: "request" }>
  | Omit<Extract<ServerProofUse, { readonly purpose: "request" }>, "body">;

export interface RedeemedProof {
  /** The body the proof belongs to, for a request. The caller compares it with what it reads. */
  readonly body: ServerProofBody | undefined;
  /** The sign-in the proof was made with, still to be verified like one that was sent. */
  readonly signIn: string;
  /** Shows the client that this server granted a token. */
  readonly certify: (grant: ServerProofGrant) => string;
}

/** How long after its answer a client may use it. */
export const ANSWER_LIFETIME_MS = 60_000;

/**
 * A use of an answer that opens nothing. `stale` is one by the sign-in's holder that came too late
 * or a second time, or is from before a restart: no guess, and a new question helps.
 */
export class ServerProofUseError extends Schema.TaggedError<ServerProofUseError>()(
  "ServerProofUseError",
  { stale: Schema.Boolean },
) {
  override get message(): string {
    return this.stale ? "This proof can no longer be used." : "Invalid proof.";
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
    /** Checks one use of an answer and uses it up. */
    readonly redeem: (
      text: string,
      use: RedeemedUse,
    ) => Effect.Effect<RedeemedProof, ServerProofUseError>;
  }
>()("weave/auth/ServerProofs") {}

const nonceText = (value: string, issuedAt: string, description: string, clientNonce: string) =>
  JSON.stringify([value, issuedAt, description, clientNonce]);

/** Counts by key in fixed windows. `count` returns the seconds to wait once a key is past `limit`. */
function makeWindowCounter(limit: number) {
  const windows = new Map<string, { readonly startedAt: number; counted: number }>();
  const isOpen = (window: { readonly startedAt: number }, now: number) =>
    now - window.startedAt < QUESTION_WINDOW_MS;
  return {
    count: (known: string, now: number): number | undefined => {
      if (!windows.has(known) && windows.size >= MAX_TRACKED_KEYS) {
        for (const [key, window] of windows) if (!isOpen(window, now)) windows.delete(key);
      }
      const key = windows.has(known) || windows.size < MAX_TRACKED_KEYS ? known : OVERFLOW_KEY;
      const window = windows.get(key);
      if (window === undefined || !isOpen(window, now)) {
        windows.set(key, { startedAt: now, counted: 1 });
        return undefined;
      }
      if (window.counted >= limit) {
        return Math.ceil((window.startedAt + QUESTION_WINDOW_MS - now) / 1_000);
      }
      window.counted++;
      return undefined;
    },
  };
}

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
  const refusals = makeWindowCounter(REFUSALS_PER_WINDOW);
  const questions = makeWindowCounter(QUESTIONS_PER_SIGN_IN);
  /** Uses made, until their answer could not be used any more. Only valid ones get here. */
  const used = new Map<string, number>();
  const now = Effect.map(Clock.monotonicTimeNanos, (nanos) => Number(nanos / 1_000_000n));
  const signatureOf = (description: string) => signer.sign(description);

  /**
   * A nonce this process can recognize as its own answer to one question without remembering it.
   * Its key lives as long as the process, so a restart ends every open exchange.
   */
  const makeNonce = Effect.fn("ServerProofs.makeNonce")(function* (question: Question) {
    const value = Base64Url.encode(yield* random.randomBytes(NONCE_RANDOM_BYTES));
    const issuedAt = String(yield* now);
    const signature = yield* nonceSigner.sign(
      nonceText(value, issuedAt, question.session, question.clientNonce),
    );
    return `${value}.${issuedAt}.${signature}`;
  });

  /** When this process made the nonce for this question, or undefined when it did not. */
  const nonceIssuedAt = Effect.fn("ServerProofs.nonceIssuedAt")(function* (answer: {
    readonly serverNonce: string;
    readonly description: string;
    readonly clientNonce: string;
  }) {
    const [value, issuedAt, signature] = answer.serverNonce.split(".");
    if (!value || !issuedAt || !signature) return undefined;
    const text = nonceText(value, issuedAt, answer.description, answer.clientNonce);
    return (yield* nonceSigner.verify(text, signature)) ? Number(issuedAt) : undefined;
  });

  const answer: ServerProofs["Service"]["answer"] = Effect.fn("ServerProofs.answer")(
    function* (request, received) {
      const at = yield* now;
      // Counted apart from failed sign-ins, so questions never hold off a sign-in.
      const refuse = Effect.suspend(() => {
        const wait = refusals.count(authClientAddressKey(request) ?? "local", at);
        return Effect.fail(
          wait === undefined
            ? new ServerProofRefusedError({})
            : new ServerProofRateLimitError({ retryAfterSeconds: wait }),
        );
      });
      const decoded = yield* Effect.option(decodeQuestion(received));
      if (Option.isNone(decoded)) return yield* refuse;
      const question = decoded.value;
      if (!question.versions.includes(SERVER_PROOF_VERSION)) return yield* refuse;
      const asked = {
        signature: Result.getOrThrow(Base64Url.decode(yield* signatureOf(question.session))),
        environmentId,
        description: question.session,
        clientNonce: question.clientNonce,
        offeredVersions: question.versions,
      };
      if (!verifyServerProofAsk({ ...asked, check: question.check })) return yield* refuse;
      const read = yield* Effect.option(
        Effect.flatMap(
          Effect.try({
            try: () => base64UrlDecodeUtf8(question.session),
            catch: (cause) => new ServerProofError({ cause }),
          }),
          decodeSessionClaims,
        ),
      );
      if (Option.isNone(read)) return yield* refuse;
      const claims = read.value;
      // A sign-in bound to a device key must not work without that key, so it is not proven here.
      if (claims.method !== "bearer-access-token" || claims.jkt !== undefined) {
        return yield* refuse;
      }
      // By session, and only now: a session can hold many tickets, which must not fill the counter.
      const wait = questions.count(claims.sid, at);
      if (wait !== undefined) {
        return yield* new ServerProofRateLimitError({ retryAfterSeconds: wait });
      }
      const row = yield* sessions
        .getById({ sessionId: claims.sid })
        .pipe(Effect.mapError((cause) => new ServerProofError({ cause })));
      const today = yield* DateTime.now;
      const state: ServerProofSessionState = Option.match(row, {
        onNone: () => "unknown",
        onSome: (session) =>
          session.revokedAt !== null
            ? "revoked"
            : session.expiresAt.epochMilliseconds <= today.epochMilliseconds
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

  const redeem: ServerProofs["Service"]["redeem"] = Effect.fn("ServerProofs.redeem")(
    function* (text, use) {
      const read = readServerProofUse(text);
      if (
        read === null ||
        read.answer.version !== SERVER_PROOF_VERSION ||
        (read.body !== undefined) !== (use.purpose === "request")
      ) {
        return yield* new ServerProofUseError({ stale: false });
      }
      const signature = yield* signatureOf(read.answer.description);
      const answer = {
        ...read.answer,
        environmentId,
        signature: Result.getOrThrow(Base64Url.decode(signature)),
      };
      const proven = use.purpose === "request" ? { ...use, body: read.body! } : use;
      if (!verifyServerProofUse(answer, proven, read.check)) {
        return yield* new ServerProofUseError({ stale: false });
      }
      const issuedAt = yield* nonceIssuedAt(answer);
      const at = yield* now;
      for (const [key, until] of used) {
        // In order of use, and each lasts about as long, so the first live one ends the sweep.
        if (until > at) break;
        used.delete(key);
      }
      const key = `${use.purpose} ${answer.serverNonce}`;
      if (issuedAt === undefined || at - issuedAt >= ANSWER_LIFETIME_MS || used.has(key)) {
        return yield* new ServerProofUseError({ stale: true });
      }
      used.set(key, at + ANSWER_LIFETIME_MS);
      return {
        body: read.body,
        signIn: `${answer.description}.${signature}`,
        certify: (grant) => makeServerProofGrantCheck(answer, grant),
      };
    },
  );

  return ServerProofs.of({ answer, redeem });
});

export const layer = Layer.effect(ServerProofs, make).pipe(Layer.provide(AuthSessions.layer));
