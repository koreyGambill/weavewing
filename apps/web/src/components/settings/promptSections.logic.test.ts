import { PROMPT_SECTION_MAX_BYTES } from "@weave/contracts";
import { expect, it } from "vite-plus/test";

import { promptSectionState, savedPromptSection } from "./promptSections.logic";

const today = { id: "questions", suggestion: "- Ask once.", revision: "r2" } as const;

it.each([
  ["no edit", undefined, "suggestion", false, false],
  ["based on today's", { text: "mine", basedOn: "- Ask once." }, "yours", false, false],
  ["based on an older one", { text: "mine", basedOn: "- Ask." }, "yours", true, true],
  ["kept over today's", { text: "mine", basedOn: "- Ask.", keptOver: "r2" }, "yours", true, false],
  [
    "kept over an earlier one",
    { text: "", basedOn: "- Ask.", keptOver: "r1" },
    "nothing",
    true,
    true,
  ],
  ["written by hand in the file", { text: "mine" }, "yours", false, false],
  ["too long", { text: "x".repeat(PROMPT_SECTION_MAX_BYTES + 1) }, "suggestion", false, false],
] as const)("reads a section with %s", (_name, edit, sends, moved, notice) => {
  expect(promptSectionState(edit, today)).toMatchObject({ sends, moved, notice });
});

it("stores the suggestion beside a changed text and nothing for an unchanged one", () => {
  expect(savedPromptSection(" - Ask twice.\n", today)).toEqual({
    text: "- Ask twice.",
    basedOn: "- Ask once.",
  });
  expect(savedPromptSection("- Ask once.\n", today)).toBeNull();
  expect(savedPromptSection("  ", today)).toEqual({ text: "", basedOn: "- Ask once." });
});
