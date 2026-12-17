import { describe, expect, it } from "vite-plus/test";

import { buildPairingUrl, extractPairingUrlFromQrPayload, parsePairingUrl } from "./pairing";

describe("buildPairingUrl", () => {
  it("uses HTTP for a schemeless IP address", () => {
    expect(buildPairingUrl("192.168.1.100:3773", "pairing-token")).toBe(
      "http://192.168.1.100:3773/#token=pairing-token",
    );
  });

  it("keeps HTTPS as the default for a schemeless hostname", () => {
    expect(buildPairingUrl("remote.example.com", "pairing-token")).toBe(
      "https://remote.example.com/#token=pairing-token",
    );
  });

  it("preserves an explicit scheme for an IP address", () => {
    expect(buildPairingUrl("https://192.168.1.100:3773", "pairing-token")).toBe(
      "https://192.168.1.100:3773/#token=pairing-token",
    );
  });
});

describe("extractPairingUrlFromQrPayload", () => {
  it("unwraps mobile deep links that carry an encoded pairing url", () => {
    expect(
      extractPairingUrlFromQrPayload(
        "weave://pair?pairingUrl=https%3A%2F%2Fremote.example.com%2Fpair%23token%3Dpairing-token",
      ),
    ).toBe("https://remote.example.com/pair#token=pairing-token");
  });
});

describe("parsePairingUrl", () => {
  it("reads hosted pairing links into backend host fields", () => {
    expect(
      parsePairingUrl(
        "https://app.t3.codes/pair?host=https%3A%2F%2Fdesktop.tailnet.ts.net%2F#token=pairing-token",
      ),
    ).toEqual({
      host: "https://desktop.tailnet.ts.net",
      code: "pairing-token",
    });
  });
});

describe("pairing through a scanned link", () => {
  const address = "tcAbC_d-123";

  it("keeps the link's tailcat address when the link is rebuilt from its fields", () => {
    const parsed = parsePairingUrl(
      `http://127.0.0.1:3773/pair#token=pairing-token&tailcat=${address}`,
    );
    expect(parsed).toEqual({
      host: "http://127.0.0.1:3773",
      code: "pairing-token",
      tailcatAddress: address,
    });
    expect(buildPairingUrl(parsed.host, parsed.code, parsed.tailcatAddress)).toBe(
      `http://127.0.0.1:3773/#token=pairing-token&tailcat=${address}`,
    );
  });

  it("uses the pasted link's token and Tailcat address when the Code field is filled", () => {
    const link = `http://127.0.0.1/pair#token=link-token&tailcat=${address}`;
    expect(buildPairingUrl(link, "old-code", "tcOldAddress")).toBe(link);
  });

  it("ignores a malformed tailcat address", () => {
    expect(
      parsePairingUrl("http://127.0.0.1:3773/pair#token=t&tailcat=--bind").tailcatAddress,
    ).toBeUndefined();
  });
});
