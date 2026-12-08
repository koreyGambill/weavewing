import { describe, expect, it, vi } from "vite-plus/test";

import { resolveHostedAppUrl } from "./publicConfig";

vi.mock("expo-constants", () => ({ default: { expoConfig: { extra: {} } } }));

describe("resolveHostedAppUrl", () => {
  it("rejects an insecure or missing hosted app URL", () => {
    expect(resolveHostedAppUrl({ hostedApp: { url: "http://app.example.test" } })).toBeNull();
    expect(resolveHostedAppUrl({})).toBeNull();
  });

  it("keeps only the origin of the hosted app URL", () => {
    expect(resolveHostedAppUrl({ hostedApp: { url: " https://app.example.test/threads/ " } })).toBe(
      "https://app.example.test",
    );
  });
});
