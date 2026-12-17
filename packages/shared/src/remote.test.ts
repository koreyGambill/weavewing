import { EnvironmentId } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildPairingAppLink,
  buildTrustedPairingInvite,
  readTrustedPairingInvite,
  readPairingAppLink,
  RemoteBackendUrlMissingError,
  RemotePairingTokenMissingError,
  RemotePairingUrlInvalidError,
  resolveRemotePairingTarget,
} from "./remote.ts";

describe("remote", () => {
  it("derives backend urls and token from a pairing url", () => {
    expect(
      resolveRemotePairingTarget({
        pairingUrl: "https://remote.example.com/pair#token=pairing-token",
      }),
    ).toEqual({
      credential: "pairing-token",
      httpBaseUrl: "https://remote.example.com/",
      wsBaseUrl: "wss://remote.example.com/",
    });
  });

  it("reads a tailcat fallback address from the pairing url fragment", () => {
    expect(
      resolveRemotePairingTarget({
        pairingUrl: "http://127.0.0.1:3773/pair#token=pairing-token&tailcat=tcAbC123",
      }),
    ).toEqual({
      credential: "pairing-token",
      httpBaseUrl: "http://127.0.0.1:3773/",
      wsBaseUrl: "ws://127.0.0.1:3773/",
      tailcatAddress: "tcAbC123",
    });
  });

  it("ignores a tailcat value that is not an address", () => {
    expect(
      resolveRemotePairingTarget({
        pairingUrl: "http://127.0.0.1:3773/pair#token=pairing-token&tailcat=--bind%3D0.0.0.0",
      }),
    ).not.toHaveProperty("tailcatAddress");
  });

  it("accepts pairing urls that still use a query token", () => {
    expect(
      resolveRemotePairingTarget({
        pairingUrl: "https://remote.example.com/pair?token=pairing-token",
      }),
    ).toEqual({
      credential: "pairing-token",
      httpBaseUrl: "https://remote.example.com/",
      wsBaseUrl: "wss://remote.example.com/",
    });
  });

  it("derives backend urls from hosted app pairing links", () => {
    expect(
      resolveRemotePairingTarget({
        pairingUrl:
          "https://app.t3.codes/pair?host=https%3A%2F%2Fdesktop.tailnet.ts.net%3A44342%2F#token=pairing-token",
      }),
    ).toEqual({
      credential: "pairing-token",
      httpBaseUrl: "https://desktop.tailnet.ts.net:44342/",
      wsBaseUrl: "wss://desktop.tailnet.ts.net:44342/",
    });
  });

  it("derives backend urls from a host and pairing code", () => {
    expect(
      resolveRemotePairingTarget({
        host: "https://remote.example.com",
        pairingCode: "pairing-token",
      }),
    ).toEqual({
      credential: "pairing-token",
      httpBaseUrl: "https://remote.example.com/",
      wsBaseUrl: "wss://remote.example.com/",
    });
  });

  it("treats a protocol-relative host as https", () => {
    expect(
      resolveRemotePairingTarget({
        host: "//remote.example.com",
        pairingCode: "pairing-token",
      }),
    ).toEqual({
      credential: "pairing-token",
      httpBaseUrl: "https://remote.example.com/",
      wsBaseUrl: "wss://remote.example.com/",
    });
  });

  it("collapses extra leading slashes instead of producing an empty host", () => {
    expect(
      resolveRemotePairingTarget({
        host: "///example.com",
        pairingCode: "pairing-token",
      }),
    ).toEqual({
      credential: "pairing-token",
      httpBaseUrl: "https://example.com/",
      wsBaseUrl: "wss://example.com/",
    });
  });

  it("does not double-prepend https when the host already carries a scheme", () => {
    expect(
      resolveRemotePairingTarget({
        host: "//https://example.com",
        pairingCode: "pairing-token",
      }),
    ).toEqual({
      credential: "pairing-token",
      httpBaseUrl: "https://example.com/",
      wsBaseUrl: "wss://example.com/",
    });
  });

  it("preserves host ports when normalizing a bare host input", () => {
    expect(
      resolveRemotePairingTarget({
        host: "myserver.com:3000",
        pairingCode: "pairing-token",
      }),
    ).toEqual({
      credential: "pairing-token",
      httpBaseUrl: "https://myserver.com:3000/",
      wsBaseUrl: "wss://myserver.com:3000/",
    });
  });

  it("rejects unsupported direct pairing URL protocols", () => {
    let pairingUrlError: unknown;
    try {
      resolveRemotePairingTarget({
        pairingUrl: "ftp://remote.example.com/pair#token=pairing-token",
      });
    } catch (cause) {
      pairingUrlError = cause;
    }

    expect(pairingUrlError).toBeInstanceOf(RemotePairingUrlInvalidError);
    expect(pairingUrlError).toMatchObject({ protocol: "ftp:" });
    expect((pairingUrlError as RemotePairingUrlInvalidError).cause).toBeUndefined();
  });

  it("uses distinct structural errors for missing pairing inputs", () => {
    expect(() => resolveRemotePairingTarget({})).toThrowError(RemoteBackendUrlMissingError);
    expect(() =>
      resolveRemotePairingTarget({ pairingUrl: "https://remote.example.com/pair" }),
    ).toThrowError(RemotePairingTokenMissingError);
    expect(() =>
      resolveRemotePairingTarget({
        host: "https://user:secret@remote.example.com/path?token=sensitive#fragment",
      }),
    ).toThrowError(
      expect.objectContaining({
        _tag: "RemotePairingCodeMissingError",
        host: "remote.example.com",
      }),
    );
  });

  it("keeps each trusted pairing grant tied to a distinct computer and address", () => {
    const laptop = {
      environmentId: EnvironmentId.make("laptop"),
      label: "Laptop",
      origin: "https://laptop.example.test",
      credential: "laptop-code",
    };
    const desktop = {
      environmentId: EnvironmentId.make("desktop"),
      label: "Desktop",
      origin: "https://desktop.example.test",
      credential: "desktop-code",
    };
    const invite = buildTrustedPairingInvite([laptop, desktop]);
    expect(new URL(invite).search).toBe("");
    expect(readTrustedPairingInvite(invite)).toEqual([laptop, desktop]);
    expect(() =>
      buildTrustedPairingInvite([laptop, { ...desktop, origin: laptop.origin }]),
    ).toThrow();
    expect(() =>
      buildTrustedPairingInvite([laptop, { ...desktop, environmentId: laptop.environmentId }]),
    ).toThrow();
    expect(() =>
      buildTrustedPairingInvite([
        laptop,
        { ...desktop, origin: "https://user:pass@desktop.example.test" },
      ]),
    ).toThrow();
  });

  it("shows trusted invite labels without control or direction characters", () => {
    const entry = (id: string, label: string) => ({
      environmentId: EnvironmentId.make(id),
      label,
      origin: `https://${id}.example.test`,
      credential: `${id}-code`,
    });
    const invite = buildTrustedPairingInvite([
      entry("laptop", "Lap\u202etop\u0000\nprod\u2066"),
      entry("desktop", "Renée’s 👩‍💻 デスクトップ"),
      entry("server", "\u202e\u0007"),
      entry("long", "x".repeat(200)),
      entry("invisible", "\u200b"),
      entry("hidden-prefix", "\u200b".repeat(64) + "Computer"),
    ]);
    const labels = readTrustedPairingInvite(invite)?.map((item) => item.label);
    expect(labels).toEqual([
      "Laptop prod",
      "Renée’s 👩‍💻 デスクトップ",
      "server.example.test",
      "x".repeat(64),
      "invisible.example.test",
      "hidden-prefix.example.test",
    ]);
    expect(readTrustedPairingInvite(invite)?.map((item) => item.environmentId)).toEqual([
      "laptop",
      "desktop",
      "server",
      "long",
      "invisible",
      "hidden-prefix",
    ]);
    const blankLooking = buildTrustedPairingInvite([
      entry("stacked", "Lap" + "\u0301".repeat(12) + "top"),
      entry("joined-stack", "Desk" + "\u0301\u200d".repeat(8) + "top"),
      entry(
        "accented",
        "ngày le\u0302\u0303 \u0e2a\u0e49\u0e21 \u0939\u093f\u0928\u094d\u0926\u0940",
      ),
      entry("marks-only", "\u0301\u0302\u0303"),
      entry("braille-blank", "\u2800\u2800"),
      entry("braille-prefix", "\u2800".repeat(64) + "Computer"),
    ]);
    expect(readTrustedPairingInvite(blankLooking)?.map((item) => item.label)).toEqual([
      "Lap" + "\u0301".repeat(6) + "top",
      "Desk" + "\u0301".repeat(6) + "top",
      "ngày le\u0302\u0303 \u0e2a\u0e49\u0e21 \u0939\u093f\u0928\u094d\u0926\u0940",
      "marks-only.example.test",
      "braille-blank.example.test",
      "Computer",
    ]);
    const fiveMarks = "\u101c\u103b\u103e\u1031\u102c\u1037";
    const sixMarks = "\u1019\u103c\u103d\u103e\u1031\u102c\u1037";
    const stackedMarks = buildTrustedPairingInvite([
      entry("five", fiveMarks),
      entry("six", sixMarks),
      entry("seven", "a" + "\u0301".repeat(7) + "b"),
    ]);
    expect(readTrustedPairingInvite(stackedMarks)?.map((item) => item.label)).toEqual([
      fiveMarks,
      sixMarks,
      "a" + "\u0301".repeat(6) + "b",
    ]);
  });

  it("round-trips pairing urls through app links on every channel scheme", () => {
    const pairingUrl = "https://vps.example.com/pair#token=ABC123";
    const appLink = buildPairingAppLink(pairingUrl);
    expect(appLink.startsWith("weave://pair?")).toBe(true);
    expect(readPairingAppLink(appLink)).toBe(pairingUrl);
    expect(readPairingAppLink(appLink.replace("weave:", "weave-dev:"))).toBe(pairingUrl);
    expect(readPairingAppLink("weave://pair")).toBeNull();
    expect(readPairingAppLink(appLink.replace("//pair?", "//pair/other?"))).toBeNull();
    expect(
      readPairingAppLink(`weave://threads?pairingUrl=${encodeURIComponent(pairingUrl)}`),
    ).toBeNull();
    expect(
      readPairingAppLink(`https://pair?pairingUrl=${encodeURIComponent(pairingUrl)}`),
    ).toBeNull();
  });
});
