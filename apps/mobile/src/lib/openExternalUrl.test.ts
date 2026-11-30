import { Linking } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { tryOpenExternalUrl } from "./openExternalUrl";

vi.mock("react-native", () => ({
  Linking: { openURL: vi.fn() },
}));

const openURL = vi.mocked(Linking.openURL);

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("tryOpenExternalUrl", () => {
  describe.each(["markdown-link", "pull-request"] as const)("%s", (target) => {
    it.each([
      "http://example.test/guide",
      "HTTPS://example.test/guide?q=sample#section",
      "mailto:docs@example.test?subject=Guide",
    ])("passes an allowed URL to the device: %s", async (url) => {
      openURL.mockResolvedValue(undefined);

      await expect(tryOpenExternalUrl(url, target)).resolves.toBe(true);
      expect(openURL).toHaveBeenCalledExactlyOnceWith(url);
    });

    it.each(["other-app://example.test", "tel:5550100", "guide.md"])(
      "keeps other destinations away from the device: %s",
      async (url) => {
        openURL.mockResolvedValue(undefined);

        await expect(tryOpenExternalUrl(url, target)).resolves.toBe(false);
        expect(openURL).not.toHaveBeenCalled();
      },
    );
  });

  it("passes a local file preview URI to the device", async () => {
    const url = "content://example.test/document";
    openURL.mockResolvedValue(undefined);

    await expect(tryOpenExternalUrl(url, "file-preview")).resolves.toBe(true);
    expect(openURL).toHaveBeenCalledExactlyOnceWith(url);
  });

  it("keeps provider sign-in URLs unchanged and out of failure logs", async () => {
    const url =
      "https://accounts.google.com/o/oauth2/v2/auth?state=private-state&code_challenge=private-challenge&redirect_uri=http%3A%2F%2F127.0.0.1%3A43123%2F";
    openURL.mockRejectedValue(new Error(`Cannot open ${url}`));
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);

    await expect(tryOpenExternalUrl(url, "provider-auth")).resolves.toBe(false);

    expect(openURL).toHaveBeenCalledWith(url);
    const diagnostics = JSON.stringify(consoleError.mock.calls);
    expect(diagnostics).toContain("accounts.google.com");
    expect(diagnostics).not.toContain("private-state");
    expect(diagnostics).not.toContain("private-challenge");
    expect(diagnostics).not.toContain("43123");
  });
});
