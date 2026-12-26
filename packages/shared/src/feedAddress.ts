const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const QUOTE = /^ {0,3}>/;
const INDENTED = /^(?: {4}|\t)/;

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

/** The Markdown's own words, without code and quoted lines. */
function ownWords(markdown: string): string {
  const lines: string[] = [];
  let fence: string | null = null;
  let blank = true;
  for (const line of markdown.split(/\r\n|\r|\n/)) {
    const mark = FENCE.exec(line)?.[1];
    if (fence !== null) {
      if (mark?.startsWith(fence) && line.trim() === mark) fence = null;
      continue;
    }
    if (mark !== undefined) {
      fence = mark;
      continue;
    }
    // An indented line after a blank one is code; elsewhere it continues a paragraph or a list.
    if (blank && INDENTED.test(line)) continue;
    blank = line.trim() === "";
    if (!QUOTE.test(line)) lines.push(line);
  }
  return withoutCodeSpans(lines.join("\n"));
}

/**
 * Whether a feed message addresses `@name` as a whole word in its own words. A name in code, in a
 * quote, in an address or as part of a longer one does not count. An empty name matches nothing.
 */
export function addressesFeedName(markdown: string, name: string): boolean {
  if (!/^[a-z0-9-]+$/.test(name)) return false;
  return new RegExp(`(?<![\\w@./:+-])@${name}(?![\\w@-]|[.:/]\\w)`, "i").test(ownWords(markdown));
}
