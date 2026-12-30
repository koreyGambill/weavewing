import { EnvironmentId, MessageId, ThreadId } from "@weave/contracts";
import { collectAssistantCitations } from "@weave/shared/assistantCitations";
import { expect, it } from "vite-plus/test";

import { draftWithReplyQuote } from "./replyCitation";

const source = {
  environmentId: EnvironmentId.make("env-1"),
  threadId: ThreadId.make("thread-1"),
  messageId: MessageId.make("message-1"),
};
const quoted = (draft: string, text: string) => {
  const result = draftWithReplyQuote(draft, source, { text, start: 4 });
  return "draft" in result
    ? {
        draft: result.draft,
        citations: collectAssistantCitations(result.draft).map(({ citation }) => citation),
      }
    : result;
};

it("adds the selected text after the draft, readable again word for word", () => {
  const result = quoted("Why?", "\ufffc It keeps (a copy)\n  for [each] server 🙂 ");
  if (!("draft" in result)) throw new Error(result.refusal);
  expect(result.draft).toMatch(/^Why\? \[Assistant quote\]\(.*\) $/);
  expect(result.citations).toMatchObject([
    { ...source, text: "It keeps (a copy)\n  for [each] server 🙂", start: 4 },
  ]);
  const second = quoted(result.draft, "for each");
  expect("citations" in second && second.citations.map(({ text }) => text)).toEqual([
    "It keeps (a copy)\n  for [each] server 🙂",
    "for each",
  ]);
});

it("refuses a selection without text or beyond a quote's length", () => {
  expect(quoted("", " \ufffc\n")).toEqual({ refusal: "The selection has no text to quote." });
  expect(quoted("", "a".repeat(8_000))).toHaveProperty("citations.0.end", 8_004);
  expect(quoted("", "a".repeat(8_001))).toEqual({
    refusal: "The selection is too long. Select a shorter passage.",
  });
});
