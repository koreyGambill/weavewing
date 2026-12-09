import { expect, it } from "vite-plus/test";
import { channelMarkdownPreview } from "./channelMarkdownPreview";

it("keeps a short body unchanged", () => {
  const body = "A [link](https://example.com) and **formatted text**.\r\n";
  expect(channelMarkdownPreview(body)).toBe(body);
});

it("closes an open fence after the eighth complete line", () => {
  const body = ["~~~ts", "1", "2", "3", "4", "5", "6", "7", "8", "~~~"].join("\n");
  expect(channelMarkdownPreview(body)).toBe("~~~ts\n1\n2\n3\n4\n5\n6\n7\n~~~");
});

it("keeps complete table rows when the next row crosses the budget", () => {
  const table = "| Task | Status |\n| --- | --- |\n| Build | Passed |\n";
  expect(channelMarkdownPreview(table + `| Long task | ${"x".repeat(1200)} |\n`)).toBe(table);
});

it("omits a single oversized line rather than cutting a token in it", () => {
  const body = `[Long label ${"x".repeat(600)}](https://example.com)`;
  expect(channelMarkdownPreview(body)).toBe("");
});

it("leaves a surrogate pair outside the preview when its line crosses the budget", () => {
  const first = "A short heading\n";
  const body = first + "x".repeat(599 - first.length) + "🌙\nNext line";
  expect(channelMarkdownPreview(body)).toBe(first);
});

it("leaves a multiline link out when its destination would be cut", () => {
  const first = "A short paragraph.\n\n";
  const body = first + "[Read the\nreport](\n" + "x".repeat(600) + ")";
  expect(channelMarkdownPreview(body)).toBe(first);
});

it("keeps a multiline link title with parentheses out of a truncated preview", () => {
  const first = "A short paragraph.\n\n";
  const body = first + '[Report](https://example.com "A title )\n' + "x".repeat(600) + '")';
  expect(channelMarkdownPreview(body)).toBe(first);
});

it("keeps an intro and up to three data rows even when the table needs the extended budget", () => {
  const header =
    "Daily spend stayed within budget.\n\n| Service | Cost | Change |\n| --- | ---: | ---: |\n";
  const data = Array.from(
    { length: 5 },
    (_, i) => `| Service ${i + 1} ${"x".repeat(195)} | $20 | +2% |\n`,
  );
  const body = header + data.join("") + "\nThe next report arrives tomorrow.";
  expect(channelMarkdownPreview(body)).toBe(header + data.slice(0, 3).join(""));
});

it("caps a five-row table that would otherwise fit inside the ordinary budget", () => {
  const header = "| Service | Cost |\n| --- | ---: |\n";
  const rows = Array.from({ length: 5 }, (_, i) => `| Service ${i + 1} | $20 |\n`);
  expect(channelMarkdownPreview(header + rows.join(""))).toBe(header + rows.slice(0, 3).join(""));
});

it("omits a table whose header and first row do not fit together", () => {
  const intro = "Daily spend summary.\n\n";
  const body = intro + "| Service | Cost |\n| --- | --- |\n" + `| ${"x".repeat(1200)} | $20 |\n`;
  expect(channelMarkdownPreview(body)).toBe(intro);
});

it("extends a fence to three code lines and reserves room for the closing marker", () => {
  const intro = "Build output follows.\n\nA\nB\nC\nD\n\n";
  const kept = "```text\ncompile\npackage\nverify\n";
  expect(channelMarkdownPreview(intro + kept + "upload\n```\n")).toBe(intro + kept + "```");
});

it("omits a fence when three complete code lines do not fit", () => {
  const intro = "Build output follows.\n\n";
  const body = intro + "```text\ncompile\npackage\n" + "x".repeat(1200) + "\n```";
  expect(channelMarkdownPreview(body)).toBe(intro);
});

it.each(["## Summary", "Summary\n-------", "Summary:"])(
  "keeps the next block with %s when it fits the extended budget",
  (intro) => {
    const opening = `A\nB\nC\nD\nE\n\n${intro}\n\n`;
    const paragraph = "The job compiled successfully.\nThe artifact passed verification.\n";
    expect(channelMarkdownPreview(opening + paragraph + "\n" + "x".repeat(1200))).toBe(
      opening + paragraph,
    );
  },
);

it.each([
  [
    "multiline code span",
    "Note: `inert\n[evil](https://evil.example)\n![img](https://evil.example/x.png)\n4\n5\n6\n7\n8\nclose`",
  ],
  ["mid-line HTML comment", "Intro <!--\n[evil](https://evil.example)\n3\n4\n5\n6\n7\n8\n-->"],
  ["mid-line HTML tag", 'Intro <a title="\n[evil](https://evil.example)\n3\n4\n5\n6\n7\n8\n">'],
  ["display math", "$$\n[evil](https://evil.example)\n3\n4\n5\n6\n7\n8\n$$"],
  [
    "reference definition title",
    '[r]: https://example.com "title\n[evil](https://evil.example)\n3\n4\n5\n6\n7\n8\nend"',
  ],
])("keeps an open %s outside the excerpt", (_name, body) => {
  expect(channelMarkdownPreview(body)).toBe("");
});

it("recognizes a valid closing fence with different leading spaces", () => {
  const body = "```\ncode\n   ```\n4\n5\n6\n7\n8\n9";
  expect(channelMarkdownPreview(body)).toBe("");
  const threeLines = "```\na\nb\nc\n   ```\n";
  expect(channelMarkdownPreview(threeLines + "6\n7\n8\n9")).toBe(threeLines + "6\n7\n8\n");
});

it("ends a quoted fence at the quote boundary without appending a stray fence", () => {
  const body = "> ```\n> a\n> b\n> c\nOutside the quote.\n6\n7\n8\n9";
  expect(channelMarkdownPreview(body)).toBe("> ```\n> a\n> b\n> c\nOutside the quote.\n6\n7\n8\n");
});

it("resets unclosed inline state at a paragraph break", () => {
  const body = "Unmatched ` in a paragraph.\n\nA separate paragraph.\n" + "x".repeat(1200);
  expect(channelMarkdownPreview(body)).toBe(
    "Unmatched ` in a paragraph.\n\nA separate paragraph.\n",
  );
});

it("closes an extended code excerpt on a new line at end of input", () => {
  const body = ["```text", "Compile", "Package", "x".repeat(620)].join("\n");
  expect(channelMarkdownPreview(body)).toBe(body + "\n```");
});
