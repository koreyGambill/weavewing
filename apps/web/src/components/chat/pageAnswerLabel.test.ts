import { describe, expect, it } from "vite-plus/test";

import { pageAnswerChipLabel } from "./pageAnswerLabel";

describe("pageAnswerChipLabel", () => {
  it.each([
    ["names the page after an answer that does not", "Palette", "Harbor", "“Harbor” · Palette"],
    [
      "names the page once when the answer starts with it",
      "Palette",
      "Palette: Harbor",
      "“Palette: Harbor”",
    ],
    [
      "names the page once when the answer holds it in any case",
      "Palette",
      "Use the harbor palette",
      "“Use the harbor palette”",
    ],
    [
      "names the page when only the cut-off part of the answer held it",
      "Palette",
      "Harbor with warmer greys and a quieter header for the Palette",
      "“Harbor with warmer greys and a quieter h…” · Palette",
    ],
  ])("%s", (_name, title, text, label) => {
    expect(pageAnswerChipLabel({ title, text })).toBe(label);
  });
});
