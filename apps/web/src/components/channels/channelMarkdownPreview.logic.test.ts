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
  [
    "code span opened on a colon line",
    "Note: `inert:\n[evil](https://evil.example)\n3\n4\n5\n6\n7\n8\nclose`",
  ],
  ["link opened on a colon line", "[Read the:\nreport](\n" + "x".repeat(1200) + ")"],
  [
    "HTML comment opened on a heading",
    "## Title <!--\n[evil](https://evil.example)\n3\n4\n5\n6\n7\n8\n9\n10\n11\n12\n-->",
  ],
  [
    "code span after a backslash-ended span",
    "`foo \\` `still open\n[evil](https://evil.example)\n3\n4\n5\n6\n7\n8\nclose`",
  ],
  [
    "HTML attribute after a backslash-ended attribute",
    'Intro <a title="x\\"> <b title=">\n[evil](https://evil.example)\n3\n4\n5\n6\n7\n8\n">',
  ],
  ["list-item fence", "- ~~~js\n  a\n  b\n  c\n  d\n  e\n  f\n  g\n  h\n  ~~~\n"],
  ["list-item fence with a blank line", "- ~~~js\n  a\n  b\n\n  d\n  e\n  f\n  g\n  h\n  ~~~\n"],
  [
    "list-item fence around a backtick fence",
    "- ~~~md\n  ```js\n  a\n  b\n  c\n  d\n  e\n  f\n  g\n  ```\n  ~~~\n",
  ],
])("keeps an open %s outside the excerpt", (_name, body) => {
  expect(channelMarkdownPreview(body)).toBe("");
});

it("recognizes a valid closing fence with different leading spaces", () => {
  const body = "```\ncode\n   ```\n4\n5\n6\n7\n8\n9";
  expect(channelMarkdownPreview(body)).toBe("```\ncode\n   ```\n4\n5\n6\n7\n8\n");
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

it.each([
  [
    "a one-line fence",
    "```sh\necho ok\n```\n\nLine 5\nLine 6\nLine 7\nLine 8\nLine 9\n",
    "```sh\necho ok\n```\n\nLine 5\nLine 6\nLine 7\nLine 8\n",
  ],
  [
    "a two-line fence after an introduction",
    "Intro:\n\n```sh\na\nb\n```\n\nLine 7\nLine 8\nLine 9\n",
    "Intro:\n\n```sh\na\nb\n```\n\nLine 7\n",
  ],
  [
    "a two-line quoted fence closed by the quote's end",
    "> ```\n> a\n> b\nOutside\n5\n6\n7\n8\n9\n",
    "> ```\n> a\n> b\nOutside\n5\n6\n7\n8\n",
  ],
  [
    "a closed list-item fence",
    "- ~~~js\n  a\n  ~~~\n\n5\n6\n7\n8\n9\n",
    "- ~~~js\n  a\n  ~~~\n\n5\n6\n7\n8\n",
  ],
  [
    "a table followed by display math",
    "| A | B |\n| - | - |\n| 1 | 2 |\n$$\n[evil](https://evil.example)\n6\n7\n8\n9\n$$",
    "| A | B |\n| - | - |\n| 1 | 2 |\n",
  ],
])("keeps %s whole", (_name, body, expected) => {
  expect(channelMarkdownPreview(body)).toBe(expected);
});

it.each([
  ["a fence", "> ".repeat(40) + "```\n" + "a\n".repeat(10)],
  ["plain text", "> ".repeat(40) + "x\n" + "a\n".repeat(10)],
  ["a list-item fence", "> ".repeat(40) + "- ```\n" + "a\n".repeat(10)],
])("reads deeply nested quotes before %s without backtracking", (_name, body) => {
  // The old patterns took 2^40 steps here, which never finishes.
  expect(channelMarkdownPreview(body).length).toBeLessThanOrEqual(1200);
});

it.each([
  "-\t```js\n  ```\n~~~js\na\nb\nc\nd\ne\nf\n```\n",
  "-\t```js\n  ```\n```\nNormal paragraph\n5\n6\n7\n8\n9\n",
])("ends the excerpt before a list-item fence whose prefix holds a tab", (body) => {
  expect(channelMarkdownPreview(body)).toBe("");
});

it("counts a display-math opener with text after a table as one of its rows", () => {
  const body = "| A | B |\n| - | - |\n| 1 | 2 |\n$$ x\n| 3 | 4 |\n| 5 | 6 |\n| 7 | 8 |\n";
  expect(channelMarkdownPreview(body)).toBe("| A | B |\n| - | - |\n| 1 | 2 |\n$$ x\n| 3 | 4 |\n");
});

it("reads a one-column heading that starts with a pipe as a setext heading", () => {
  const body = "| Title\n---\nLine 3\nLine 4\nLine 5\nLine 6\nLine 7\nLine 8\nLine 9\n";
  expect(channelMarkdownPreview(body)).toBe(body);
  const table = "| Title\n:---\n| 1\n| 2\n| 3\n| 4\n";
  expect(channelMarkdownPreview(table)).toBe("| Title\n:---\n| 1\n| 2\n| 3\n");
});
