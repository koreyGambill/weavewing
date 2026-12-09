import { parseMarkdown } from "react-native-enriched-markdown/src/web/parseMarkdown";
import { expect, it } from "vite-plus/test";
import {
  boundedMarkdownPreview,
  markdownWithTableBreaks,
  neutralizeUntrustedMarkdown,
} from "./markdownDocument";

const flags = { latexMath: false, admonitions: true, preserveWindowsPaths: true };
const video = '<video src="https://example.test/clip.mp4"';
const hostileMarkdown = [
  video,
  '<video src="file:///example.mp4"',
  `hello\n${video}`,
  `> ${video}`,
  `- ${video}`,
  '<video\nsrc="https://example.test/clip.mp4"\n>',
  "| Attachment |\n| --- |\n| ![x](https://example.test/a|b) |",
];

it("detects media in the original text with the bundled parser", async () => {
  const original = await parseMarkdown(video, flags);
  expect(JSON.stringify(original)).toContain('"type":"Video"');
});

it.each(hostileMarkdown)("blocks media in the native parser for %s", async (markdown) => {
  const ast = await parseMarkdown(
    markdownWithTableBreaks(neutralizeUntrustedMarkdown(markdown)),
    flags,
  );
  expect(JSON.stringify(ast)).not.toMatch(/"type":"(?:Image|Video)"/);
});

it("preserves comparisons, code, and autolinks", () => {
  const markdown = "x < 5 and `Array<string>` and `!items[0]` and <https://example.test>";
  expect(neutralizeUntrustedMarkdown(markdown)).toBe(markdown);
});

it("closes the preview fence using complete code lines and a bounded source prefix", async () => {
  const code = "const values: Array<string> = !items[0];";
  const full = `Summary\n\n~~~ts\n${(code + "\n").repeat(300)}~~~`;
  const preview = boundedMarkdownPreview(full);
  expect(preview).toBe(`Summary\n\n~~~ts\n${(code + "\n").repeat(8)}~~~`);
  const ast = await parseMarkdown(preview, flags);
  expect(ast.children?.map(({ type }) => type)).toEqual(["Paragraph", "CodeBlock"]);
});

it("drops an incomplete block after a complete block", () => {
  expect(boundedMarkdownPreview("Summary\n\n[" + "x".repeat(900))).toBe("Summary");
});
