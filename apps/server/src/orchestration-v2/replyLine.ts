import { parseAssistantReactions } from "@weave/shared/messageReactions";

import { plainLine } from "./groups/keepChecking.ts";

/** How much of a reply is read for its line; enough to pass a heading or a short code block. */
export const REPLY_LINE_SOURCE_CHARS = 1_024;

/** Fills the widest thread list; a narrower one cuts it further. */
const REPLY_LINE_CHARS = 140;

const FENCE = /^\s*(?:```|~~~)/;
const HEADING = /^\s{0,3}#{1,6}(?:\s|$)/;
/** Under a line, it makes that line a heading. */
const HEADING_UNDERLINE = /^\s{0,3}(?:=+|-{2,})\s*$/;
const TABLE_RULE = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)+\|?\s*$/;
/** Table rows, rules, indented code, and lines that hold only markup. */
const WORDLESS =
  /^(?:\s*\||\s*(?:[-*_]\s*){3,}$|(?: {4}|\t)|\s*<!--.*-->\s*$|\s*<summary\b|\s*<\/?[a-z][^>]*>\s*$)/i;
const LINKS_ONLY = /^\s*(?:!?\[[^\]]*\]\([^)]*\)[\s,;·|]*)+$/;
const QUOTE_MARKER = /^\s*(?:>\s*)+/;
const LIST_MARKER = /^\s*(?:[-*+]|\d{1,3}[.)])\s+(?:\[[ x]\]\s+)?/i;
const ALL_BOLD = /^\s*(\*\*|__)(?:(?!\1).)+\1:?\s*$/;
const SENTENCE_END = /[.!?…]["'”’)\]]*$/u;
/** A path, a file name or an address, with a line number or not. */
const FILE_OR_ADDRESS =
  /^(?:https?:\/\/\S+|\S*\/\S*|[\w.-]*\w\.[a-z][a-z0-9]{0,7})(?::\d+)*[,;]?$/i;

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

/** Whether a line says something, rather than naming what follows, a file or a list entry. */
function isSentence(line: string, words: string, listed: boolean): boolean {
  if (SENTENCE_END.test(words)) return true;
  if (LINKS_ONLY.test(line) || ALL_BOLD.test(line)) return false;
  const count = words.split(" ");
  if (count.every((word) => FILE_OR_ADDRESS.test(word))) return false;
  return listed ? count.length > 3 : !words.endsWith(":") || count.length > 3;
}

/**
 * A reply from its first real sentence on, as one plain line for the thread list. Null when it has
 * none, as an acknowledgement, a table or a code block alone.
 */
export function replyLine(reply: string): string | null {
  const lines = parseAssistantReactions(reply).body.split(/\r?\n/);
  const text: string[] = [];
  let length = 0;
  let fenced = false;
  let table = false;
  for (const [index, line] of lines.entries()) {
    if (FENCE.test(line)) {
      fenced = !fenced;
      continue;
    }
    const next = lines[index + 1] ?? "";
    table = line.includes("|") && (table || TABLE_RULE.test(next) || TABLE_RULE.test(line));
    if (fenced || table || HEADING.test(line) || WORDLESS.test(line)) continue;
    if (HEADING_UNDERLINE.test(next) || HEADING_UNDERLINE.test(line)) continue;
    const unquoted = line.replace(QUOTE_MARKER, "");
    const listed = LIST_MARKER.test(unquoted);
    // Entries follow their lead-in only in the chat, where they stand below each other.
    if (listed && text.length > 0) break;
    const content = unquoted.replace(LIST_MARKER, "");
    const words = plainLine(withoutInlineMarkup(content));
    if (words === "" || !isSentence(content, words, listed)) continue;
    text.push(words);
    length += words.length + 1;
    if (listed || length > REPLY_LINE_CHARS) break;
  }
  return text.length === 0 ? null : cutAtWord(text.join(" "));
}
