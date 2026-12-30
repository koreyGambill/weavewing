import { describe, expect, it } from "vite-plus/test";

import { truncate, truncateAtWord } from "./String.ts";

describe("truncate", () => {
  it("cuts by Unicode code point so emoji stay whole", () => {
    expect(truncate("👍👍👍", 5)).toBe("👍👍👍");
    expect(truncate("👍👍👍👍", 3)).toBe("👍👍👍...");
  });

  it("trims before measuring", () => {
    expect(truncate("  hello  ", 5)).toBe("hello");
  });
});

describe("truncateAtWord", () => {
  it.each([
    ["fits as it is", 13, "fits as it is"],
    ["do agents do better within their own family", 38, "do agents do better within their own…"],
    ["ends right at a word", 11, "ends right…"],
    ["first, second and third", 9, "first…"],
    ["first line\nsecond line", 14, "first line…"],
  ])("ends %j within %i characters at a whole word", (text, maxLength, expected) => {
    expect(truncateAtWord(text, maxLength)).toBe(expected);
    expect(expected.length).toBeLessThanOrEqual(maxLength);
  });

  it("cuts inside a word when ending before it would lose most of the text", () => {
    expect(truncateAtWord("see https://example.com/a/long/path", 20)).toBe("see https://example…");
    expect(truncateAtWord("👍👍👍👍", 3)).toBe("👍👍…");
  });
});
