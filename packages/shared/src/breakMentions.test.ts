import { expect, it } from "vite-plus/test";

import { breakMentions } from "./breakMentions.ts";
import { collectComposerContextReferences } from "./composerContextReferences.ts";
import { collectComposerInlineTokens, SKILL_MENTION_PATTERN } from "./composerInlineTokens.ts";
import { replaceThreadLinks } from "./threadLinks.ts";

it("leaves no skill, command, file, goal or chat in text someone else wrote", () => {
  const text =
    "$deploy now, € /deploy and @secret.txt, see [goal](weave-context://v1/goal/other) or <weave-thread://v1/other> ";
  const plain = breakMentions(text);
  expect(collectComposerInlineTokens(text).map(({ value }) => value)).toEqual([
    "deploy",
    "secret.txt,",
  ]);
  expect(collectComposerInlineTokens(plain)).toEqual([]);
  expect([...plain.matchAll(SKILL_MENTION_PATTERN)]).toEqual([]);
  expect(plain).not.toMatch(/(^|\s)\/|@secret|\$deploy/);
  expect(collectComposerContextReferences(text)).toHaveLength(1);
  expect(collectComposerContextReferences(plain)).toEqual([]);
  expect(replaceThreadLinks(text, () => "chat")).toContain("or chat");
  expect(replaceThreadLinks(plain, () => "chat")).toBe(plain);
  // It reads the same, and an ordinary path keeps its text.
  expect(plain.replaceAll("\u2060", "")).toBe(text);
  expect(breakMentions("nightly.log:12 /home/you/app.sqlite")).toBe(
    "nightly.log:12 /home/you/app.sqlite",
  );
});
