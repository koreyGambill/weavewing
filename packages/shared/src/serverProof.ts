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

export interface ServerProofGrant {
  readonly accessToken: string;
  readonly expiresInSeconds: number;
}

export interface ServerProofAnswer extends ServerProofQuestion {
  readonly version: number;
  readonly serverNonce: string;
}

/** What one answer of the server is used for. Each purpose may use an answer once. */
export type ServerProofUse =
  | { readonly purpose: "token" }
  | ({ readonly purpose: "socket"; readonly socket: "rpc" | "media" } & RequestLine)
  | ({ readonly purpose: "request"; readonly body: ServerProofBody } & RequestLine);

/**
 * The body a request's proof belongs to. It travels in the proof, so a server can check the proof
 * first and then read no more than was announced.
 */
export interface ServerProofBody {
  readonly size: number;
  readonly hash: string;
}

export const serverProofBody = (bytes: Uint8Array): ServerProofBody => ({
  size: bytes.length,
  hash: Base64Url.encode(sha256(bytes)),
});

interface RequestLine {
  readonly method: string;
  /** Path and query, as sent. The proof of a socket itself does not count toward them. */
  readonly target: string;
}

/** The query parameter that carries a socket's proof. */
const SOCKET_PROOF_QUERY_PARAM = "wsProof";

/** `target` as a socket's proof covers it: with every other parameter as sent, in its place. */
export function withoutSocketProof(target: string): string {
  const [path = "", ...rest] = target.split("?");
  const kept = rest
    .join("?")
    .split("&")
    .filter((part) => part !== "" && part.split("=", 1)[0] !== SOCKET_PROOF_QUERY_PARAM);
  return kept.length === 0 ? path : `${path}?${kept.join("&")}`;
}

/**
 * `address` with the proof that opens this one socket. Call it last, because the proof covers every
 * other parameter. Added as text: setting a parameter on a URL writes the whole query anew, which
 * can spell what is signed differently.
 */
export function withSocketProof(
  address: string,
  socket: "rpc" | "media",
  answer: ServerProofAnswer,
): string {
  const { protocol, host, pathname, search } = new URL(address);
  const target = `${pathname}${search}`;
  const proof = makeServerProofUse(answer, { purpose: "socket", socket, method: "GET", target });
  return `${protocol}//${host}${target}${search === "" ? "?" : "&"}${SOCKET_PROOF_QUERY_PARAM}=${proof}`;
}

const utf8 = (value: string) => new TextEncoder().encode(value);

/**
 * Each message has its own label and a fixed list of fields. A JSON array keeps them apart, so no
 * two different inputs read the same.
 */
const checkValue = (
  signature: Uint8Array,
  label: `weave-server-proof/${"ask" | "answer" | "granted" | ServerProofUse["purpose"]}`,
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

const answerFields = (answer: ServerProofAnswer) => [
  answer.version,
  ...questionFields(answer),
  answer.serverNonce,
];

const hashOf = (value: string) => Base64Url.encode(sha256(utf8(value)));

const useValue = (answer: ServerProofAnswer, use: ServerProofUse) =>
  checkValue(answer.signature, `weave-server-proof/${use.purpose}`, [
    ...answerFields(answer),
    ...(use.purpose === "token"
      ? []
      : use.purpose === "socket"
        ? [use.socket, use.method, withoutSocketProof(use.target)]
        : [use.method, use.target, use.body.size, use.body.hash]),
  ]);

const grantValue = (answer: ServerProofAnswer, grant: ServerProofGrant) =>
  checkValue(answer.signature, "weave-server-proof/granted", [
    ...answerFields(answer),
    hashOf(grant.accessToken),
    grant.expiresInSeconds,
  ]);

const answerValue = (answer: ServerProofAnswer, state: ServerProofSessionState) =>
  checkValue(answer.signature, "weave-server-proof/answer", [...answerFields(answer), state]);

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

/** The part of an answer that a use carries, without the signature and the server's id. */
type CarriedAnswer = Omit<ServerProofAnswer, "signature" | "environmentId">;

/** One use of the server's answer, as sent in a header, an address or a body. */
export const makeServerProofUse = (answer: ServerProofAnswer, use: ServerProofUse): string =>
  [
    answer.version,
    answer.offeredVersions.join("."),
    answer.description,
    answer.clientNonce,
    answer.serverNonce,
    ...(use.purpose === "request" ? [use.body.size, use.body.hash] : []),
    Base64Url.encode(useValue(answer, use)),
  ].join("~");

/** Reads a use without believing it, or null when it has another shape. `body` is for a request. */
export function readServerProofUse(text: string): {
  readonly answer: CarriedAnswer;
  readonly body: ServerProofBody | undefined;
  readonly check: string;
} | null {
  const parts =
    /^(\d{1,4})~(\d{1,4}(?:\.\d{1,4}){0,15})~([\w-]{1,4096})~([\w-]{43})~([\w.-]{1,256})(?:~(0|[1-9]\d{0,11})~([\w-]{43}))?~([\w-]{43})$/.exec(
      text,
    );
  return parts === null
    ? null
    : {
        answer: {
          version: Number(parts[1]),
          offeredVersions: parts[2]!.split(".").map(Number),
          description: parts[3]!,
          clientNonce: parts[4]!,
          serverNonce: parts[5]!,
        },
        body: parts[7] === undefined ? undefined : { size: Number(parts[6]), hash: parts[7] },
        check: parts[8]!,
      };
}

export const verifyServerProofUse = (
  answer: ServerProofAnswer,
  use: ServerProofUse,
  check: string,
): boolean => matches(useValue(answer, use), check);

/** Lets the client know that the token it received comes from the server that proved itself. */
export const makeServerProofGrantCheck = (
  answer: ServerProofAnswer,
  grant: ServerProofGrant,
): string => Base64Url.encode(grantValue(answer, grant));

export const verifyServerProofGrant = (
  answer: ServerProofAnswer,
  grant: ServerProofGrant & { readonly check: string },
): boolean => matches(grantValue(answer, grant), grant.check);
