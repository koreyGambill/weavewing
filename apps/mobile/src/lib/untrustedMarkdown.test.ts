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
  "<!-- a -->\n    ![x](https://example.test/a.png)",
  '<!-- a -->\n    <video src="https://example.test/clip.mp4">',
  "<div>\n    ![x](https://example.test/a.png)\n</div>\n    ![x](https://example.test/a.png)",
  "<?php ?>\n\t![x](https://example.test/a.png)",
  "<![CDATA[ x ]]>\n    ![x](https://example.test/a.png)",
  "<!DOCTYPE x>\n    ![x](https://example.test/a.png)",
  "<script>x</script>\n    ![x](https://example.test/a.png)",
  "<b>\n    ![x](https://example.test/a.png)",
  "> <!-- a -->\n>     ![x](https://example.test/a.png)",
  "- <!-- a -->\n\n      ![x](https://example.test/a.png)",
  "- a\n  - <!-- a -->\n        ![x](https://example.test/a.png)",
  '\uFEFF```\n<video src="https://example.test/clip.mp4">\n```',
  "\uFEFF~~~\n[c](file:///etc/passwd)\n~~~",
  "|a|\n|-|\n```\n![x](https://example.test/a.png)\n```",
  "|a|\n|-|\n~~~\n[c](file:///etc/passwd)\n~~~",
  "> |a|\n> |-|\n> ```\n> ![x](https://example.test/a.png)\n> ```",
  "- |a|\n  |-|\n  ```\n  ![x](https://example.test/a.png)\n  ```",
  "[^a]: javascript:alert(1)\n\n[^a]",
  "[^a]: intent://x\n\ntext[^a]",
  "www.x.test/[c](javascript:alert(1))",
  "https://x.test/[c](intent://x)",
  "https://x.test/[c][r]\n\n[r]: file:///x",
  "|a|b|\n|-|-|\n|[c](javascript:alert(1)//|y)|z|",
  "ftp://example.test/x",
  "x@y.test1. a",
  "|a|\n|-|\n\n```\n![x](https://example.test/a.png)\n```",
  "https://x.test/@a/[c](javascript:alert(1))",
  "<https://x.test/@a> b@c.test1. a",
];

const nonHttpLinks = (node: {
  type?: string;
  attributes?: { url?: string };
  children?: readonly unknown[];
}): string[] => [
  ...(node.type === "Link" && !/^https?:\/\//i.test(node.attributes?.url ?? "")
    ? [node.attributes?.url ?? ""]
    : []),
  ...(node.children ?? []).flatMap((child) => nonHttpLinks(child as typeof node)),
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
  expect(nonHttpLinks(ast)).toEqual([]);
});

it.each([
  "[^1]: ```\n    ![x](file:///etc/passwd)\n    ```\n",
  "[^1]: ~~~\n    ![x](javascript:alert(1))\n    ~~~\n",
  "[^1]: ```\n    [click](file:///etc/passwd)\n    ```\n",
  "[^1]: ~~~\n    [click](javascript:alert(1))\n    ~~~\n",
  "[^1]:\n\n    ```\n    [click](file:///etc/passwd)\n    ```\n",
  "<!-- a -->\n    [click](file:///etc/passwd)",
  "<!-- a -->\n\t[click](intent://example)",
  "> <!-- a -->\n>     [click](file:///etc/passwd)",
])("leaves no non-http link in the native parser for %s", async (markdown) => {
  const clean = neutralizeUntrustedMarkdown(markdown);
  expect(clean).not.toBeNull();
  const ast = await parseMarkdown(markdownWithTableBreaks(clean ?? ""), flags);
  expect(nonHttpLinks(ast)).toEqual([]);
  expect(JSON.stringify(ast)).toMatch(/x|click/);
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

it.each([
  ["See the note[^1].\n\n[^1]: Details", "Details"],
  ["Mirror at ftp://mirror.example.test/pub", "mirror.example.test"],
  ["Contact ops@example.test.", "example.test"],
])("keeps %j as Markdown without a link that forces plain text", async (markdown, text) => {
  const clean = neutralizeUntrustedMarkdown(markdown);
  expect(clean).not.toBeNull();
  const ast = await parseMarkdown(markdownWithTableBreaks(clean ?? ""), flags);
  expect(nonHttpLinks(ast)).toEqual([]);
  expect(JSON.stringify(ast)).toContain(text);
});

it.each([
  "https://example.test/@author/post",
  "See https://example.test/@scope/pkg@1.0.0/index.js for it",
  "<https://example.test/@channel>",
])("keeps the web link %s", async (markdown) => {
  const ast = await parseMarkdown(neutralizeUntrustedMarkdown(markdown) ?? "", flags);
  const json = JSON.stringify(ast);
  expect(json).toContain('"type":"Link"');
  expect(json).not.toContain("&#64;");
  expect(nonHttpLinks(ast)).toEqual([]);
});

it("keeps a fenced code block that a blank line separates from a table", async () => {
  const markdown = "| a |\n| - |\n| 1 |\n\n```ts\nconst x = 1;\n```";
  const clean = neutralizeUntrustedMarkdown(markdown) ?? "";
  const ast = await parseMarkdown(markdownWithTableBreaks(clean), flags);
  expect(JSON.stringify(ast)).toContain('"type":"CodeBlock"');
});
