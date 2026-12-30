import * as Base64Url from "effect/encoding/Base64Url";
import { describe, expect, it } from "vite-plus/test";

import {
  makeServerProof,
  makeServerProofAsk,
  makeServerProofGrantCheck,
  makeServerProofUse,
  readServerProofUse,
  serverProofBody,
  readSignInToken,
  type ServerProofAnswer,
  type ServerProofUse,
  verifyServerProof,
  verifyServerProofAsk,
  verifyServerProofGrant,
  verifyServerProofUse,
  withoutSocketProof,
  withSocketProof,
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

describe("using a server's answer", () => {
  const request: ServerProofUse = {
    purpose: "request",
    method: "POST",
    target: "/api/auth/pairing-token?scope=one",
    body: serverProofBody(new TextEncoder().encode('{"scopes":[]}')),
  };
  const socket: ServerProofUse = {
    purpose: "socket",
    socket: "media",
    method: "GET",
    target: "/api/voice/stream?language=en",
  };
  const uses: ReadonlyArray<readonly [string, ServerProofUse]> = [
    ["a token", { purpose: "token" }],
    ["the main socket", { ...socket, socket: "rpc" }],
    ["a media socket", socket],
    ["another media route", { ...socket, target: "/api/device-hub/phone/ws?language=en" }],
    ["a media request that sends", { ...socket, method: "POST" }],
    ["another media query", { ...socket, target: "/api/voice/stream?language=de" }],
    ["a request", request],
    ["another method", { ...request, method: "PUT" }],
    ["another query", { ...request, target: "/api/auth/pairing-token?scope=all" }],
    [
      "another body",
      { ...request, body: serverProofBody(new TextEncoder().encode('{"scopes":["a"]}')) },
    ],
    // Both are invalid as text, where they would read the same.
    ["bytes that are no text", { ...request, body: serverProofBody(Uint8Array.of(0xff)) }],
    ["other bytes that are no text", { ...request, body: serverProofBody(Uint8Array.of(0xfe)) }],
  ];

  it.each(uses)("accepts the value made for %s, and only for that", (_, use) => {
    const read = readServerProofUse(makeServerProofUse(answer, use));
    expect(read).not.toBeNull();
    expect(read!.body).toEqual(use.purpose === "request" ? use.body : undefined);
    const carried = { ...answer, ...read!.answer };
    expect(carried).toEqual(answer);
    expect(uses.filter(([, other]) => verifyServerProofUse(carried, other, read!.check))).toEqual([
      [_, use],
    ]);
  });

  it("never takes the answer or the question for a use", () => {
    for (const [, use] of uses) {
      expect(verifyServerProofUse(answer, use, makeServerProof(answer, "active"))).toBe(false);
      expect(verifyServerProofUse(answer, use, makeServerProofAsk(answer))).toBe(false);
    }
  });

  it("tells the token the server granted from any other", () => {
    const grant = { accessToken: "token", expiresInSeconds: 600 };
    const check = makeServerProofGrantCheck(answer, grant);
    expect(verifyServerProofGrant(answer, { ...grant, check })).toBe(true);
    expect(verifyServerProofGrant(answer, { ...grant, accessToken: "other", check })).toBe(false);
    expect(verifyServerProofGrant(answer, { ...grant, expiresInSeconds: 9, check })).toBe(false);
  });

  it.each([
    ["wss://host.example/ws?a=one%20two&b=+", "&", "/ws?a=one%20two&b=+"],
    ["wss://host.example/ws", "?", "/ws"],
    ["wss://host.example/ws?", "?", "/ws"],
  ])("adds a socket's proof to %s without changing what is signed", (address, joint, target) => {
    const signed = withSocketProof(address, "rpc", answer);
    const use = { purpose: "socket", socket: "rpc", method: "GET", target } as const;
    expect(signed).toBe(
      `wss://host.example${target}${joint}wsProof=${makeServerProofUse(answer, use)}`,
    );
    expect(withoutSocketProof(signed)).toBe(`wss://host.example${target}`);
  });

  it.each(["", "1~1~D", `${makeServerProofUse(answer, uses[0]![1])}~more`])(
    "reads nothing from %j",
    (text) => expect(readServerProofUse(text)).toBeNull(),
  );

  it.each([
    ["/ws?wsProof=x", "/ws"],
    ["/ws?a=1&wsProof=x&b=2", "/ws?a=1&b=2"],
    ["/ws?wsProof=x&wsProofs=y", "/ws?wsProofs=y"],
    ["/ws", "/ws"],
  ])("covers %s as %s", (target, covered) => {
    expect(withoutSocketProof(target)).toBe(covered);
    const proof = makeServerProofUse(answer, { ...socket, target: covered });
    expect(verifyServerProofUse(answer, { ...socket, target }, proof.slice(-43))).toBe(true);
  });

  // Fixed with their complete text, computed apart from this code. Clients that shipped send
  // exactly these, so a change here needs a new version, even if both sides change together.
  it("keeps version 1's texts", () => {
    expect(makeServerProofUse(answer, { purpose: "token" })).toBe(
      "1~1~ZGVzY3JpcHRpb24~AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE~server-nonce~t2lLyLVcY8fdbnULOMnkTNCVqnguAdIoE96HvuFCQpM",
    );
    expect(makeServerProofUse(answer, socket)).toBe(
      "1~1~ZGVzY3JpcHRpb24~AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE~server-nonce~CpNNNMqFboQxZgX54B1g7O3iYfTrktnBywPZ-QW_Xx8",
    );
    expect(makeServerProofUse(answer, request)).toBe(
      "1~1~ZGVzY3JpcHRpb24~AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE~server-nonce~13~60-XGy_KS72mYCMozQDW1tzfkFvdp5Qzbvub34UOQ5s~NRpjo85ZS5Wcl5JHxUhyPRN_epA1q66lT0OWNK2BNK0",
    );
    expect(makeServerProofGrantCheck(answer, { accessToken: "token", expiresInSeconds: 600 })).toBe(
      "H6JzTXUbMVtmayFAM--qicFDV1N4sN7hCIIPVODLYKc",
    );
  });
});
