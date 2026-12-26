// Scans by hand, because a post from outside reaches the server here: remark overflows its stack on
// deeply nested quotes and takes seconds for 16 KB of unclosed emphasis.
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const QUOTE = /^ {0,3}>/;
const INDENTED = /^(?: {4}|\t)/;
const DEFINITION = /^ {0,3}\[[^\]]*\]:/;
/** Starts a block of its own, so it does not go on a quote above it. */
const OWN_BLOCK = /^ {0,3}(?:#|[-*+][ \t]|\d{1,9}[.)][ \t])/;

/** Drops code spans: a run of backticks up to the next run of the same length. */
function withoutCodeSpans(text: string): string {
  const runs = [...text.matchAll(/`+/g)];
  const closing = new Map<number, number>();
  const following = new Map<number, number>();
  for (let index = runs.length - 1; index >= 0; index--) {
    const length = runs[index]![0].length;
    const next = following.get(length);
    if (next !== undefined) closing.set(index, next);
    following.set(length, index);
  }
  let kept = "";
  let at = 0;
  for (let index = 0; index < runs.length; index++) {
    const close = closing.get(index);
    if (close === undefined) continue;
    kept += `${text.slice(at, runs[index]!.index)} `;
    at = runs[close]!.index + runs[close]![0].length;
    index = close;
  }
  return kept + text.slice(at);
}

const TARGET = String.raw`\((?:[^()\\]|\\.|\([^()]*\))*\)`;
const IMAGE = new RegExp(String.raw`!\[[^[\]]*\](?:${TARGET}|\[[^\]]*\])?`, "gs");
const LINK_TARGET = new RegExp(String.raw`\]${TARGET}`, "gs");
const COMMENT = /<!--.*?-->/gs;
/** An HTML tag with its attributes, or an address in angle brackets. */
const TAG = /<[a-z/!?](?:"[^"]*"|'[^']*'|[^<>"'])*>/gi;
const ADDRESS = /(?:\b[a-z][a-z0-9+.-]{0,30}:\/\/|\bwww\.)\S+/gi;
/** Emphasis that wraps a word. Inside one, an underscore belongs to it. */
const EMPHASIS = /[*~]+|(?<![\p{L}\p{N}_])_+(?=\S)|(?<!_)_+(?![\p{L}\p{N}_])/gu;

/** The words a reader sees as the writer's own: no code, quotes, markup, images or link targets. */
function ownWords(markdown: string): string {
  const lines: string[] = [];
  let fence: string | null = null;
  let blank = true;
  let quoting = false;
  for (const line of markdown.split(/\r\n|\r|\n/)) {
    const mark = FENCE.exec(line)?.[1];
    if (fence !== null) {
      if (mark?.startsWith(fence) && line.trim() === mark) fence = null;
      continue;
    }
    if (mark !== undefined) {
      fence = mark;
      quoting = false;
      continue;
    }
    // An indented line after a blank one is code; elsewhere it continues a paragraph or a list.
    if (blank && INDENTED.test(line)) continue;
    blank = line.trim() === "";
    if (QUOTE.test(line)) {
      quoting = /[^>\s]/.test(line);
      continue;
    }
    // A paragraph in a quote goes on without the mark until a blank line or another block.
    if (blank || OWN_BLOCK.test(line)) quoting = false;
    if (!quoting && !DEFINITION.test(line)) lines.push(line);
  }
  return withoutCodeSpans(lines.join("\n"))
    .replace(COMMENT, "")
    .replace(IMAGE, " ")
    .replace(LINK_TARGET, "]")
    .replace(TAG, "")
    .replace(ADDRESS, " ")
    .replace(EMPHASIS, "");
}

/**
 * Whether a feed message addresses `@name` as a whole word in its own visible words. A name in
 * code, in a quote, in an address or as part of a longer word, in any script, does not count. An
 * empty name matches nothing.
 */
export function addressesFeedName(markdown: string, name: string): boolean {
  if (!/^[a-z0-9-]+$/.test(name)) return false;
  // Letter by letter: a case-insensitive Unicode match would also take look-alikes such as ſ for s.
  const anyCase = name.replace(/[a-z]/g, (letter) => `[${letter}${letter.toUpperCase()}]`);
  return new RegExp(
    `(?<![\\p{L}\\p{M}\\p{N}_@./:+-])@${anyCase}(?![\\p{L}\\p{M}\\p{N}_@-]|[.:/][\\p{L}\\p{N}_])`,
    "u",
  ).test(ownWords(markdown));
}
