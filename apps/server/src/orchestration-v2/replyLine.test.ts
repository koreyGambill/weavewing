import { describe, expect, it } from "vite-plus/test";

import { replyLine } from "./replyLine.ts";

describe("replyLine", () => {
  it.each([
    ["plain text", "The banner is fine.", "The banner is fine."],
    [
      "bold, italic, code and links",
      "**Done.** See `docs/a_b.md`, [the *map*](https://acme.example/m) and ~~two~~ __three__ more.",
      "Done. See docs/a_b.md, the map and two three more.",
    ],
    ["a heading above text", "## Answer\n\nAll 14 prices are right.", "All 14 prices are right."],
    [
      "a heading above a bold sentence",
      "## Answer\n\n**Yes, build profiles, and soon.** I like the place you chose.",
      "Yes, build profiles, and soon. I like the place you chose.",
    ],
    ["an underlined heading", "Answer\n======\n\nIt works.", "It works."],
    ["a label above text", "**What I changed:**\n\nThe start page.", "The start page."],
    ["a short label", "Answer:\n\nIt works.", "It works."],
    ["the lead-in of a list", "I found two links:\n\n- one\n- two", "I found two links:"],
    ["a list first", "- [ ] Rotated the keys.\n- Checked the log.", "Rotated the keys."],
    ["entries without a sentence", "- alpha\n- beta\n\nBoth are fine.", "Both are fine."],
    ["a file name first", "`docs/plan.md`\n\nThe plan is ready.", "The plan is ready."],
    ["a link first", "[plan.md](/tmp/plan.md)\n\nThe plan is ready.", "The plan is ready."],
    ["a picture first", "![Chart](chart.png)\n\nSales went up.", "Sales went up."],
    ["a table without outer bars", "a | b\n--|--\n1 | 2\n\nBoth fit.", "Both fit."],
    ["a short reply", "Done", "Done"],
    ["a reaction above a heading", "[react 1:ack]\n## Answer\n\nIt holds.", "It holds."],
    ["a quote", "> You asked.\n\nYes.", "You asked. Yes."],
    ["a code block", "```ts\nconst a = 1;\n```\n\nIt compiles.", "It compiles."],
    ["a table", "| a | b |\n|---|---|\n| 1 | 2 |\n\nBoth fit.", "Both fit."],
    ["a rule and a comment", "---\n<!-- note -->\nReady.", "Ready."],
    ["an image", "![Chart](chart.png) Sales went up.", "Sales went up."],
    ["snake_case and sums", "Set max_line_width to 2 * 3 * 4.", "Set max_line_width to 2 * 3 * 4."],
    ["escaped signs", "Costs \\*about\\* $4.", "Costs *about* $4."],
    ["hidden characters", "All\u202e\u200b good\u0000now.", "All good now."],
    ["a reaction above text", "[react 1:ack]\n\nI suggest **Shade**.", "I suggest Shade."],
    ["markup a cut left open", "See [the long docum](https://acme.exam", "See the long docum"],
  ])("reads %s as one plain line", (_, reply, line) => {
    expect(replyLine(reply)).toBe(line);
  });

  it.each([
    "",
    "[react 1:ack]",
    "[react 1:ack 2:ack]",
    "[quiet]",
    "```\nconst done = true;\n```",
    "| Product | Price |\n|---|---|\n| Striped awning | $192 for the sale. |",
    "a | b\n--|--\n1 | 2",
    "## Answer",
    "## Files\n\n- [plan.md](/tmp/plan.md)\n- `src/app.ts:12`",
    "![Chart](chart.png)",
    "**Answer**",
    "***",
  ])("finds no sentence in %j", (reply) => {
    expect(replyLine(reply)).toBeNull();
  });

  it("cuts a long reply at a word, and a long word between its characters", () => {
    const line = replyLine("The welcome e-mail is shorter now, ".repeat(20))!;
    expect(line.length).toBeLessThanOrEqual(140);
    expect(line).toMatch(/(The|welcome|e-mail|is|shorter|now)…$/);
    expect(replyLine("🙂".repeat(300))).toBe(`${"🙂".repeat(139)}…`);
  });
});
