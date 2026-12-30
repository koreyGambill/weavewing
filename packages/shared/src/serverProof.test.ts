import * as Base64Url from "effect/encoding/Base64Url";
import { describe, expect, it } from "vite-plus/test";

import {
  makeServerProof,
  makeServerProofAsk,
  readSignInToken,
  type ServerProofAnswer,
  verifyServerProof,
  verifyServerProofAsk,
} from "./serverProof.ts";

const answer: ServerProofAnswer = {
  signature: new Uint8Array(32).fill(7),
  environmentId: "environment-1",
  description: "ZGVzY3JpcHRpb24",
  clientNonce: Base64Url.encode(new Uint8Array(32).fill(1)),
  offeredVersions: [1],
  version: 1,
  serverNonce: "server-nonce",
};

const changedQuestions = [
  ["another signature", { signature: new Uint8Array(32).fill(8) }],
  ["another server", { environmentId: "environment-2" }],
  ["another description", { description: "b3RoZXI" }],
  ["an earlier question", { clientNonce: Base64Url.encode(new Uint8Array(32).fill(3)) }],
  ["other offered versions", { offeredVersions: [1, 2] }],
] satisfies ReadonlyArray<readonly [string, Partial<ServerProofAnswer>]>;

describe("server proof", () => {
  it.each(["active", "expired", "revoked", "unknown"] as const)(
    "tells the client that its session is %s",
    (state) => {
      expect(verifyServerProof({ ...answer, proof: makeServerProof(answer, state) })).toBe(state);
    },
  );

  it.each([
    ...changedQuestions,
    ["another version", { version: 2 }],
    ["another server nonce", { serverNonce: "other" }],
  ] satisfies ReadonlyArray<readonly [string, Partial<ServerProofAnswer>]>)(
    "refuses a proof made for %s",
    (_, change) => {
      const proof = makeServerProof({ ...answer, ...change }, "active");
      expect(verifyServerProof({ ...answer, proof })).toBeNull();
    },
  );

  it("accepts a question from the sign-in's holder", () => {
    expect(verifyServerProofAsk({ ...answer, check: makeServerProofAsk(answer) })).toBe(true);
  });

  it.each(changedQuestions)("refuses a question made for %s", (_, change) => {
    const check = makeServerProofAsk({ ...answer, ...change });
    expect(verifyServerProofAsk({ ...answer, check })).toBe(false);
  });

  it("never takes one message for the other", () => {
    expect(verifyServerProof({ ...answer, proof: makeServerProofAsk(answer) })).toBeNull();
    expect(verifyServerProofAsk({ ...answer, check: makeServerProof(answer, "active") })).toBe(
      false,
    );
  });

  it.each(["", "not base64url!", "AAAA"])("refuses the malformed value %j", (value) => {
    expect(verifyServerProof({ ...answer, proof: value })).toBeNull();
    expect(verifyServerProofAsk({ ...answer, check: value })).toBe(false);
  });

  // Fixed so that a changed label or field order, which other releases would refuse, is noticed.
  it("keeps version 1's check values", () => {
    expect(makeServerProofAsk(answer)).toBe("CFQx1l09sK1TvsZOfcYgPP2lqX8i--nnGX7Yg4AAhuM");
    expect(makeServerProof(answer, "active")).toBe("dezcmmoQ3QWgBsAMpTME-epd9Ax-fX2sNVxsM2-DNyI");
  });

  it.each([
    "b1.0b0e7a52-9d5c-4f0e-8a53-0d3b1f6c2a11.c2hvcnQ",
    "a:b.c2lnbmF0dXJl",
    "description.dG9vLXNob3J0",
    "no-signature",
    "one.two.three",
  ])("has nothing to ask about the token %s", (token) => {
    expect(readSignInToken(token)).toBeNull();
  });
});
