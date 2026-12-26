import { describe, expect, it } from "vite-plus/test";

import { addressesFeedName } from "./feedAddress.ts";

describe("addressesFeedName", () => {
  it.each([
    ["@sam which columns does it have?"],
    ["Which columns, @Sam?"],
    ["(@sam) please look"],
    ["Ask @sam.\n\nThanks"],
    ["`code` first, then @sam"],
    ["```\nblock\n```\n@sam below a block"],
    ["- item\n    @sam in a list that goes on"],
    ["An `unclosed span and @sam"],
  ])("hears %j", (text) => {
    expect(addressesFeedName(text, "sam")).toBe(true);
  });

  it.each([
    ["Sam, which columns?"],
    ["@samuel or @sam-dev or @sam_x"],
    ["mail alex@sam.example or @sam.example"],
    ["https://example.com/@sam/post"],
    ["see `@sam` in the config"],
    ["see ``a ` @sam`` there"],
    ["```\n@sam\n```"],
    ["~~~ts\n@sam\n```\n@sam\n~~~"],
    ["```\n@sam in a block that never closes"],
    ["Example:\n\n    @sam"],
    ["> @sam said so"],
  ])("does not hear %j", (text) => {
    expect(addressesFeedName(text, "sam")).toBe(false);
  });

  it("hears nothing without a name, and reads a hostile body quickly", () => {
    expect(addressesFeedName("@ and @sam", "")).toBe(false);
    expect(addressesFeedName("` ``".repeat(5_000), "sam")).toBe(false);
  });
});
