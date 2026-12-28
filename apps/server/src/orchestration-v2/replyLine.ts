import { parseAssistantReactions } from "@weave/shared/messageReactions";

import { plainLine } from "./groups/keepChecking.ts";

/** How much of a reply is read for its line; enough to pass a heading or a short code block. */
export const REPLY_LINE_SOURCE_CHARS = 1_024;

/** Fills the widest thread list; a narrower one cuts it further. */
const REPLY_LINE_CHARS = 140;

const FENCE = /^\s*(?:```|~~~)/;
const HEADING = /^\s{0,3}#{1,6}\s+/;
/** Rules, table rows and lines that hold only markup say nothing on their own. */
const WORDLESS = /^\s*(?:\||(?:[-*_]\s*){3,}$|<!--.*-->\s*$|<\/?[a-z][^>]*>\s*$)/i;
const BLOCK_MARKER = /^\s*(?:>\s*)*(?:(?:[-*+]|\d{1,3}[.)])\s+(?:\[[ x]\]\s+)?)?/i;

const withoutInlineMarkup = (text: string) =>
  text
    .replaceAll(/!\[[^\]]*\]\([^)]*(?:\)|$)/g, "")
    .replaceAll(/\[([^\]]*)\]\([^)]*(?:\)|$)/g, "$1")
    .replaceAll(/<(https?:[^>\s]+)>/g, "$1")
    .replaceAll(/<\/?[a-z][a-z0-9-]*(?:\s[^>]*)?>/gi, "")
    .replaceAll(/(`+)(.+?)\1/g, "$2")
    .replaceAll(/(\*\*|__|~~)(?=\S)(.+?)(?<=\S)\1/g, "$2")
    .replaceAll(/(?<![\w*\\])\*(?=[^\s*])(.+?)(?<=[^\s*\\])\*(?![\w*])/g, "$1")
    .replaceAll(/(?<!\w)_(?=[^\s_])(.+?)(?<=[^\s_])_(?!\w)/g, "$1")
    // What a cut through the reply left open.
    .replaceAll(/\*\*|~~|(?<!\w)__(?=\S)/g, "")
    .replaceAll(/\\([\\`*_{}[\]()#+.!|>~-])/g, "$1");

function cutAtWord(line: string): string {
  const characters = [...line];
  if (characters.length <= REPLY_LINE_CHARS) return line;
  const start = characters.slice(0, REPLY_LINE_CHARS - 1).join("");
  const space = start.lastIndexOf(" ");
  return `${(space > start.length / 2 ? start.slice(0, space) : start).replace(/[\s,;:–—-]+$/u, "")}…`;
}

/**
 * The start of a reply as one plain line for the thread list, or null when it holds no words, as an
 * acknowledgement does. A heading stands in only for a reply without other text.
 */
export function replyLine(reply: string): string | null {
  const headings: string[] = [];
  const lines: string[] = [];
  let fenced = false;
  let length = 0;
  for (const line of parseAssistantReactions(reply).body.split(/\r?\n/)) {
    if (FENCE.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (fenced || WORDLESS.test(line)) continue;
    const heading = HEADING.test(line);
    const words = plainLine(
      withoutInlineMarkup(line.replace(heading ? HEADING : BLOCK_MARKER, "")),
    );
    if (words === "") continue;
    (heading ? headings : lines).push(words);
    if (!heading) length += words.length + 1;
    if (length > REPLY_LINE_CHARS) break;
  }
  const words = (lines.length > 0 ? lines : headings).join(" ");
  return words === "" ? null : cutAtWord(words);
}
