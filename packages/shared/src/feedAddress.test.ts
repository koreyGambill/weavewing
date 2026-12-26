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
    ["_@sam_ and __@sam__"],
    ["> quoted\n\n@sam below a quote"],
    ["> quoted\n- @sam in a list below"],
    ["[@sam](https://example.com) and **@sam**"],
    ["见 @sam，谢谢"],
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
    ["> quoted\n@sam goes on in the quote"],
    ["[the list](https://example.com/?person=@sam)"],
    ["https://example.com/?person=@sam"],
    ["www.example.com/?a=1&b=@sam"],
    ["<https://example.com/?person=@sam>"],
    ["[list]: https://example.com/?person=@sam\n\nThe [list]"],
    ['<a title="@sam">someone</a>'],
    ['<a title="x>@sam">someone</a>'],
    ["<!-- @sam -->"],
    ["![@sam](https://example.com/a.png)"],
    ["@samé, @samб and @sam名"],
    ["é@sam"],
    ["@sam**uel**"],
    ["@ſam"],
  ])("does not hear %j", (text) => {
    expect(addressesFeedName(text, "sam")).toBe(false);
  });

  it("hears nothing without a name, and reads a hostile body quickly", () => {
    expect(addressesFeedName("@ and @sam", "")).toBe(false);
    for (const part of [
      "` ``",
      ">",
      "- ",
      "[a](",
      "![",
      "*a",
      "_",
      "<a ",
      "<a '",
      "<!--",
      "a",
      "(",
    ]) {
      const hostile = part.repeat(Math.floor(16_000 / part.length));
      expect(addressesFeedName(`${hostile}\n\n@sam`, "sam")).toBe(true);
    }
  });
});
