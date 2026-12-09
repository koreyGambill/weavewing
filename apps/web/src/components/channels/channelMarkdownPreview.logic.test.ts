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
  expect(channelMarkdownPreview(table + `| Long task | ${"x".repeat(600)} |\n`)).toBe(table);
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
