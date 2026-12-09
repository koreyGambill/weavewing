import { parseMarkdown } from "react-native-enriched-markdown/src/web/parseMarkdown";
import { expect, it } from "vite-plus/test";
import {
  boundedMarkdownPreview,
  markdownWithTableBreaks,
  neutralizeUntrustedMarkdown,
} from "./markdownDocument";

import mobilePackage from "../../package.json";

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
  'a `\n<video src="https://example.test/clip.mp4">\n` b',
  `[a](https://x.test "\n<video\nsrc='https://example.test/clip.mp4' ")`,
  `[a]: https://x.test "\n<video src='https://example.test/clip.mp4'>\n"`,
  '[a](\n<video src="https://example.test/clip.mp4">)',
  "https://x.test/![x](https://example.test/a.png)",
  "https://x.test/![x](file:///example.png)",
  "[^1]: ```\n    ![x](file:///etc/passwd)\n    ```\n",
  '[^1]: ~~~\n    <video src="https://example.test/clip.mp4">\n    ~~~',
];

it("detects media in the original text with the bundled parser", async () => {
  const original = await parseMarkdown(video, flags);
  expect(JSON.stringify(original)).toContain('"type":"Video"');
});

it.each(hostileMarkdown)("blocks media in the native parser for %s", async (markdown) => {
  const clean = neutralizeUntrustedMarkdown(markdown);
  expect(clean).not.toBeNull();
  const ast = await parseMarkdown(markdownWithTableBreaks(clean ?? ""), flags);
  expect(JSON.stringify(ast)).not.toMatch(/"type":"(?:Image|Video)"/);
});

it.each([
  "[^1]: ```\n    ![x](file:///etc/passwd)\n    ```\n",
  "[^1]: ~~~\n    ![x](javascript:alert(1))\n    ~~~\n",
])("leaves no non-http link in the native parser for %s", async (markdown) => {
  const clean = neutralizeUntrustedMarkdown(markdown);
  expect(clean).not.toBeNull();
  const ast = await parseMarkdown(markdownWithTableBreaks(clean ?? ""), flags);
  const links: string[] = [];
  const collect = (node: { type?: string; url?: string; children?: readonly unknown[] }) => {
    if (node.type === "Link") links.push(node.url ?? "");
    node.children?.forEach((child) => collect(child as typeof node));
  };
  collect(ast);
  expect(links.filter((url) => !/^https?:\/\//i.test(url))).toEqual([]);
  expect(JSON.stringify(ast)).toContain("x");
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

it("keeps video playback compiled out of the mobile Markdown renderer", () => {
  // Feed content is untrusted and the native parser can disagree with the sanitizer.
  expect(mobilePackage["enriched-markdown"].enableVideo).toBe(false);
});

it.each([">".repeat(799) + "a", ">".repeat(16_384), "*_".repeat(8192), "> ".repeat(20) + "nested"])(
  "uses plain text for pathological Markdown %#",
  (source) => expect(neutralizeUntrustedMarkdown(source)).toBeNull(),
);

it.each([
  "javascript:alert(1)",
  "file:///example",
  "intent://example",
  "tel:123",
  "mailto:a@example.test",
])("renders %s links as plain text", async (url) => {
  const clean = neutralizeUntrustedMarkdown(`[Example](${url})\n\n[Other][ref]\n\n[ref]: ${url}`);
  expect(clean).not.toBeNull();
  const ast = await parseMarkdown(clean ?? "", flags);
  expect(JSON.stringify(ast)).not.toContain('"type":"Link"');
  expect(JSON.stringify(ast)).toContain("Example");
  expect(JSON.stringify(ast)).toContain("Other");
});

it("previews a long single paragraph without showing its Markdown delimiters", async () => {
  const preview = boundedMarkdownPreview(`**${"Words ".repeat(400).trimEnd()}**`);
  const ast = await parseMarkdown(preview, flags);
  expect(JSON.stringify(ast)).toContain("Words Words");
  expect(JSON.stringify(ast)).not.toContain("*");
});
