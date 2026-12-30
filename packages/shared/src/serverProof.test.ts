import * as Base64Url from "effect/encoding/Base64Url";
import { describe, expect, it } from "vite-plus/test";

import {
  makeServerProof,
  readSignInToken,
  type ServerProofInput,
  verifyServerProof,
} from "./serverProof.ts";

const input: ServerProofInput = {
  signature: new Uint8Array(32).fill(7),
  environmentId: "environment-1",
  description: "ZGVzY3JpcHRpb24",
  clientNonce: Base64Url.encode(new Uint8Array(32).fill(1)),
  serverNonce: Base64Url.encode(new Uint8Array(32).fill(2)),
};

describe("server proof", () => {
  it.each(["active", "expired", "revoked", "unknown"] as const)(
    "tells the client that its session is %s",
    (state) => {
      expect(verifyServerProof({ ...input, proof: makeServerProof(input, state) })).toBe(state);
    },
  );

  it.each([
    ["another signature", { signature: new Uint8Array(32).fill(8) }],
    ["another server", { environmentId: "environment-2" }],
    ["another description", { description: "b3RoZXI" }],
    ["an earlier question", { clientNonce: input.serverNonce }],
    ["swapped nonces", { clientNonce: input.serverNonce, serverNonce: input.clientNonce }],
  ])("refuses a proof made for %s", (_, change) => {
    const proof = makeServerProof({ ...input, ...change }, "active");
    expect(verifyServerProof({ ...input, proof })).toBeNull();
  });

  it.each(["", "not base64url!", "AAAA"])("refuses the malformed proof %j", (proof) => {
    expect(verifyServerProof({ ...input, proof })).toBeNull();
  });

  // Fixed so that a changed label or field order, which older clients would refuse, is noticed.
  it("keeps version 1's check value", () => {
    expect(makeServerProof(input, "active")).toBe("oOfe-n09DQ261R7gC9KLY_kWVUxCxCuQFslYrKWX6Mo");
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
