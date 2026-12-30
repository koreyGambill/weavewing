import { hmac } from "@noble/hashes/hmac";
import { sha256 } from "@noble/hashes/sha2";
import * as Mac from "effect/crypto/Mac";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Result from "effect/Result";

/**
 * How a server shows that it issued a saved sign-in, `<description>.<signature>`, without the
 * signature being sent; see docs/internals/environment-auth.md.
 */
export const SERVER_PROOF_VERSION = 1;

export const SERVER_PROOF_NONCE_BYTES = 32;

/** What the server holds under the session number in the description. */
export type ServerProofSessionState = "active" | "expired" | "revoked" | "unknown";
const SESSION_STATES: ReadonlyArray<ServerProofSessionState> = [
  "active",
  "expired",
  "revoked",
  "unknown",
];

export interface ServerProofQuestion {
  /** The sign-in's 32 decoded signature bytes. Both sides know them and neither sends them. */
  readonly signature: Uint8Array;
  readonly environmentId: string;
  readonly description: string;
  readonly clientNonce: string;
  readonly offeredVersions: ReadonlyArray<number>;
}

export interface ServerProofAnswer extends ServerProofQuestion {
  readonly version: number;
  readonly serverNonce: string;
}

const utf8 = (value: string) => new TextEncoder().encode(value);

/**
 * Each message has its own label and a fixed list of fields. A JSON array keeps them apart, so no
 * two different inputs read the same.
 */
const checkValue = (
  signature: Uint8Array,
  label: "weave-server-proof/ask" | "weave-server-proof/answer",
  fields: ReadonlyArray<string | number | ReadonlyArray<number>>,
) => hmac(sha256, signature, utf8(JSON.stringify([label, ...fields])));

const questionFields = (question: ServerProofQuestion) => [
  question.offeredVersions,
  question.environmentId,
  Base64Url.encode(sha256(utf8(question.description))),
  question.clientNonce,
];

const askValue = (question: ServerProofQuestion) =>
  checkValue(question.signature, "weave-server-proof/ask", questionFields(question));

const answerValue = (answer: ServerProofAnswer, state: ServerProofSessionState) =>
  checkValue(answer.signature, "weave-server-proof/answer", [
    answer.version,
    ...questionFields(answer),
    answer.serverNonce,
    state,
  ]);

const matches = (expected: Uint8Array, received: string) => {
  const decoded = Base64Url.decode(received);
  return Result.isSuccess(decoded) && Mac.timingSafeEqual(expected, decoded.success);
};

/** The two parts of a saved sign-in, or null for a token of another shape, which cannot be asked about. */
export function readSignInToken(
  token: string,
): { readonly description: string; readonly signature: Uint8Array } | null {
  const parts = /^([\w-]+)\.([\w-]+)$/.exec(token);
  if (parts === null) return null;
  const signature = Base64Url.decode(parts[2]!);
  return Result.isSuccess(signature) && signature.success.length === 32
    ? { description: parts[1]!, signature: signature.success }
    : null;
}

/** Shows the server that the asker holds the sign-in, before it looks anything up. */
export const makeServerProofAsk = (question: ServerProofQuestion): string =>
  Base64Url.encode(askValue(question));

export const verifyServerProofAsk = (
  question: ServerProofQuestion & { readonly check: string },
): boolean => matches(askValue(question), question.check);

export const makeServerProof = (
  answer: ServerProofAnswer,
  state: ServerProofSessionState,
): string => Base64Url.encode(answerValue(answer, state));

/** The session's state as the issuing server stated it, or null when this is not that server's proof. */
export const verifyServerProof = (
  answer: ServerProofAnswer & { readonly proof: string },
): ServerProofSessionState | null =>
  SESSION_STATES.find((state) => matches(answerValue(answer, state), answer.proof)) ?? null;
