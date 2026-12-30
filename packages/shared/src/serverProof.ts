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

const SERVER_LABEL = `weave-server-proof:v${SERVER_PROOF_VERSION}:server`;

export const SERVER_PROOF_NONCE_BYTES = 32;

/** What the server holds under the session number in the description. */
export type ServerProofSessionState = "active" | "expired" | "revoked" | "unknown";
const SESSION_STATES: ReadonlyArray<ServerProofSessionState> = [
  "active",
  "expired",
  "revoked",
  "unknown",
];

export interface ServerProofInput {
  /** The sign-in's signature, decoded. Both sides know it and neither sends it. */
  readonly signature: Uint8Array;
  readonly environmentId: string;
  readonly description: string;
  readonly clientNonce: string;
  readonly serverNonce: string;
}

const utf8 = (value: string) => new TextEncoder().encode(value);

const checkValue = (input: ServerProofInput, state: ServerProofSessionState) =>
  hmac(
    sha256,
    input.signature,
    // A JSON array keeps the fields apart, so no two different inputs read the same.
    utf8(
      JSON.stringify([
        SERVER_LABEL,
        input.environmentId,
        Base64Url.encode(sha256(utf8(input.description))),
        input.clientNonce,
        input.serverNonce,
        state,
      ]),
    ),
  );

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

export const makeServerProof = (input: ServerProofInput, state: ServerProofSessionState): string =>
  Base64Url.encode(checkValue(input, state));

/** The session's state as the issuing server stated it, or null when this is not that server's proof. */
export function verifyServerProof(
  input: ServerProofInput & { readonly proof: string },
): ServerProofSessionState | null {
  const proof = Base64Url.decode(input.proof);
  if (Result.isFailure(proof)) return null;
  return (
    SESSION_STATES.find((state) => Mac.timingSafeEqual(checkValue(input, state), proof.success)) ??
    null
  );
}
