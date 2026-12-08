import { describe, expect, it } from "vite-plus/test";

import { withoutPreviewAssetToken } from "./PreviewAssetUrl.ts";

describe("withoutPreviewAssetToken", () => {
  it("keeps only the opened file path in an annotation URL", () => {
    const origin = "http://localhost:3773";
    const token = `fixture.${"s".repeat(43)}`;
    const path = `/api/assets/${token}/document.html`;
    expect(withoutPreviewAssetToken(`${origin}${path}`, origin)).toBe(
      `${origin}/api/assets/document.html`,
    );
    expect(withoutPreviewAssetToken(`https://example.test${path}`, origin)).toBe(
      `https://example.test${path}`,
    );
  });
});
