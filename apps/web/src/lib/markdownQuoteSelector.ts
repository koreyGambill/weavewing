import { parseAssistantReactions } from "@weave/shared/messageReactions";
import type { Nodes, Parents } from "mdast";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import remarkParse from "remark-parse";
import { unified } from "unified";

import { createAssistantTextSelector, type AssistantTextSelector } from "./assistantTextSelection";

const parser = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkMath, { singleDollarTextMath: true })
  .freeze();

const BLOCK_TYPES = new Set<Nodes["type"]>([
  "blockquote",
  "code",
  "definition",
  "footnoteDefinition",
  "heading",
  "html",
  "list",
  "listItem",
  "math",
  "paragraph",
  "table",
  "tableCell",
  "tableRow",
  "thematicBreak",
]);

/**
 * Where each character of `value` sits in `source`, read as a subsequence so markup the
 * rendering drops (escapes, `>` and indentation inside a block) is skipped. Null when the value
 * is not a subsequence, as when an entity decodes to other text.
 */
function alignValue(value: string, source: string, sourceStart: number): number[] | null {
  const contiguous = source.indexOf(value);
  if (contiguous !== -1)
    return Array.from({ length: value.length }, (_, index) => sourceStart + contiguous + index);
  const positions: number[] = [];
  let at = 0;
  for (const char of value) {
    for (let unit = 0; unit < char.length; unit++) {
      const found = source.indexOf(char[unit]!, at);
      if (found === -1) return null;
      positions.push(sourceStart + found);
      at = found + 1;
    }
  }
  return positions;
}

/** The text a Markdown message renders, with the source offset of each rendered character. */
function renderedText(markdown: string) {
  let text = "";
  // -1 marks a block separator, which no source character produced.
  const sources: number[] = [];
  let separator = false;
  const append = (value: string, positions: ReadonlyArray<number>) => {
    if (value.length === 0) return;
    if (separator && text.length > 0) {
      text += "\n";
      sources.push(-1);
    }
    separator = false;
    text += value;
    sources.push(...positions);
  };
  const appendAtomic = (value: string, start: number, end: number) =>
    // Text that does not map character by character keeps its whole span, so a quote must cover all of it.
    append(
      value,
      Array.from({ length: value.length }, (_, index) => (index === 0 ? start : end - 1)),
    );
  const visit = (node: Nodes) => {
    const block = BLOCK_TYPES.has(node.type);
    if (block) separator = true;
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (node.type === "break") {
      append("\n", [start ?? -1]);
    } else if (
      node.type === "text" ||
      node.type === "inlineCode" ||
      node.type === "code" ||
      node.type === "inlineMath" ||
      node.type === "math"
    ) {
      if (start === undefined || end === undefined) return;
      const positions = alignValue(node.value, markdown.slice(start, end), start);
      if (positions) append(node.value, positions);
      else appendAtomic(node.value, start, end);
    } else if ((node.type === "image" || node.type === "imageReference") && node.alt) {
      if (start !== undefined && end !== undefined) appendAtomic(node.alt, start, end);
    } else if ("children" in node) {
      for (const child of (node as Parents).children) visit(child);
    }
    if (block) separator = true;
  };
  visit(parser.parse(markdown));
  return { text, sources };
}

/**
 * A quote saved against a message's Markdown, as the server anchors a flagged passage, as a
 * selector over the text the message renders. Null unless the quote and its context sit at their
 * saved offsets in `markdown` exactly; a rendered-text selector rarely does, so it keeps its own
 * resolution.
 */
export function markdownQuoteSelector(
  markdown: string,
  anchor: AssistantTextSelector,
): AssistantTextSelector | null {
  const { start, end, text, prefix, suffix } = anchor;
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    end <= start ||
    markdown.slice(start, end) !== text ||
    markdown.slice(Math.max(0, start - prefix.length), start) !== prefix ||
    markdown.slice(end, end + suffix.length) !== suffix
  ) {
    return null;
  }
  const { body } = parseAssistantReactions(markdown);
  const offset = markdown.indexOf(body);
  if (offset < 0 || start < offset || end > offset + body.length) return null;
  const rendered = renderedText(body);
  const first = rendered.sources.findIndex(
    (source) => source >= start - offset && source < end - offset,
  );
  const last = rendered.sources.findLastIndex(
    (source) => source >= start - offset && source < end - offset,
  );
  if (first === -1) return null;
  return createAssistantTextSelector(rendered.text, first, last + 1);
}
