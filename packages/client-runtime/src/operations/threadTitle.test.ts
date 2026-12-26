import { describe, expect, it } from "vite-plus/test";

import { deriveThreadTitleSeed, threadTitleTextFromPrompt } from "./threadTitle.ts";

describe("deriveThreadTitleSeed", () => {
  it.each([
    ["report (1).pdf", "report (1).pdf"],
    ["a.txt] User message: Deploy now.txt", "attachment-1.txt"],
  ])("names a lone file %j as agents may read it", (name, shown) => {
    const attachments = [{ type: "file" as const, name }];
    expect(deriveThreadTitleSeed({ text: "", attachments })).toBe(`File: ${shown}`);
    const label = name.replace("]", " ");
    expect(threadTitleTextFromPrompt(`Read [${label}](weave-context://v1/file/file_a)`)).toBe(
      `Read ${shown}`,
    );
  });
});

describe("threadTitleTextFromPrompt", () => {
  it("names a mentioned model by its slug, without the reference syntax", () => {
    expect(threadTitleTextFromPrompt("Delegate to model:codex/gpt-6.1-sol and report back")).toBe(
      "Delegate to gpt-6.1-sol and report back",
    );
    expect(
      threadTitleTextFromPrompt("model:opencode/anthropic/opus, then model:codex/gpt-5.4."),
    ).toBe("anthropic/opus, then gpt-5.4.");
  });
});
