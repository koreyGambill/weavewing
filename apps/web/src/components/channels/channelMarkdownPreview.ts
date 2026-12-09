const PREVIEW_CHARACTERS = 600;
const PREVIEW_LINES = 8;
const EXTENDED_CHARACTERS = 1200;
const EXTENDED_LINES = 12;
const TABLE_ROWS = 3;
const MIN_CODE_LINES = 3;
const FENCE_BODY = /^( {0,3})(`{3,}|~{3,})(.*)$/;
const LIST_FENCE_BODY = /^([ \t]*(?:[-+*]|\d{1,9}[.)])[ \t]+)(`{3,}|~{3,})(.*)$/;
const INDENTED_FENCE = /^( *)(`{3,}|~{3,})[ \t]*$/;
const QUOTE = /^(?: {0,3}>[ \t]?)*/;
const HEADING = /^ {0,3}#{1,6}(?:[ \t]|$)/;
const SETEXT = /^ {0,3}(?:=+|-+)[ \t]*$/;
// A math opener interrupts a table only when nothing follows it; `$$ x` is another row.
const BLOCK_START =
  /^ {0,3}(?:#{1,6}(?:[ \t]|$)|`{3,}|~{3,}|>|(?:[-+*]|\d{1,9}[.)])(?:[ \t]|$)|(?:[-*_][ \t]*){3,}$|\$\$+[ \t]*$)/;
const TABLE_DELIMITER = /^ {0,3}\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;
const MATH_FENCE = /^ {0,3}(\$\$+)[ \t]*$/;
const REFERENCE_TITLE = /^ {0,3}\[(?:\\.|[^\]\\])+\]:[ \t]*(?:<[^>]+>|\S+)[ \t]+(["'(])/;

type Line = { text: string; end: number; terminated: boolean };
type Boundary = { index: number; suffix: string };

function completeLines(body: string): Line[] {
  const lines: Line[] = [];
  const prefix = body.slice(0, EXTENDED_CHARACTERS + 2);
  for (const match of prefix.matchAll(/([^\r\n]*)(\r\n|\r|\n|$)/g)) {
    const end = match.index + match[0].length;
    if (match[0] === "" || (!match[2] && end < body.length)) break;
    lines.push({ text: match[1]!, end, terminated: Boolean(match[2]) });
    if (lines.length > EXTENDED_LINES) break;
  }
  return lines;
}

function normalFit(line: Line, index: number): boolean {
  return index < PREVIEW_LINES && line.end <= PREVIEW_CHARACTERS;
}

function extendedFit(line: Line, index: number): boolean {
  return index < EXTENDED_LINES && line.end <= EXTENDED_CHARACTERS;
}

function tableColumns(line: string): number {
  return line
    .replace(/\\./g, "x")
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|").length;
}

function tableStarts(lines: readonly Line[], index: number): boolean {
  const header = lines[index]?.text ?? "";
  const delimiter = lines[index + 1]?.text ?? "";
  return (
    /(^|[^\\])\|/.test(header) &&
    TABLE_DELIMITER.test(delimiter) &&
    // A bare run of hyphens under a one-column header underlines a setext heading instead.
    !SETEXT.test(delimiter) &&
    tableColumns(header) === tableColumns(delimiter)
  );
}

function tableRow(line: Line | undefined): line is Line {
  return line !== undefined && Boolean(line.text.trim()) && !BLOCK_START.test(line.text);
}

function tableBoundary(lines: readonly Line[], index: number): Boundary | null {
  let last = index + 1;
  while (last < index + 1 + TABLE_ROWS) {
    const next = lines[last + 1];
    if (!tableRow(next) || !extendedFit(next, last + 1)) break;
    last++;
  }
  return last > index + 1 ? { index: last, suffix: "" } : null;
}

// The quote prefix is matched on its own: a pattern that follows the repeated prefix
// backtracks exponentially on nested quotes, because each "> >" splits two ways.
function afterQuote(body: RegExp, line: string): readonly [string, string, string, string] | null {
  const quote = QUOTE.exec(line)![0];
  const match = body.exec(line.slice(quote.length));
  return match ? [line, quote + match[1]!, match[2]!, match[3]!] : null;
}

function quoteDepth(line: string): number {
  return QUOTE.exec(line)?.[0].split(">").length ?? 1;
}

function fenceBoundary(
  lines: readonly Line[],
  index: number,
  indent: string,
  marker: string,
): Boundary | null {
  const depth = quoteDepth(indent);
  let safe: Boundary | null = null;
  for (let next = index + 1; next < lines.length; next++) {
    const line = lines[next]!;
    if (quoteDepth(line.text) < depth) return { index: next - 1, suffix: "" };
    const close = afterQuote(FENCE_BODY, line.text);
    if (
      close &&
      quoteDepth(close[1]!) === depth &&
      close[2]![0] === marker[0] &&
      close[2]!.length >= marker.length &&
      !close[3]!.trim()
    ) {
      return extendedFit(line, next) ? { index: next, suffix: "" } : safe;
    }
    if (next - index > MIN_CODE_LINES && !normalFit(line, next)) break;
    const suffix = (line.terminated ? "" : "\n") + indent + marker;
    if (!extendedFit(line, next + 1) || line.end + suffix.length > EXTENDED_CHARACTERS) break;
    if (next - index >= MIN_CODE_LINES) safe = { index: next, suffix };
  }
  return safe;
}

/** Finds the closing line of a fence opened on a list-item line, inside the ordinary budget. */
function listFenceEnd(
  lines: readonly Line[],
  index: number,
  indent: number,
  marker: string,
): number | null {
  for (let next = index + 1; next < lines.length; next++) {
    const line = lines[next]!;
    if (!line.text.trim()) continue;
    const close = INDENTED_FENCE.exec(line.text);
    const spaces = /^ */.exec(line.text)![0].length;
    if (spaces < indent) return null;
    if (
      close &&
      spaces - indent <= 3 &&
      close[2]![0] === marker[0] &&
      close[2]!.length >= marker.length
    ) {
      return normalFit(line, next) ? next : null;
    }
  }
  return null;
}

function inlineBoundaries() {
  let labelDepth = 0;
  let destinationDepth = 0;
  let destinationEnd: string | null = null;
  let code = 0;
  let html: "comment" | "tag" | null = null;
  let htmlQuote: string | null = null;
  let referenceTitle: string | null = null;
  const isOpen = () => Boolean(labelDepth || destinationDepth || code || html || referenceTitle);

  return {
    isOpen,
    consume(line: string) {
      if (!line.trim()) {
        labelDepth = 0;
        destinationDepth = 0;
        destinationEnd = null;
        code = 0;
        html = null;
        htmlQuote = null;
        referenceTitle = null;
        return;
      }
      const reference = !isOpen() ? REFERENCE_TITLE.exec(line) : null;
      const text = reference ? line.slice(reference[0].length) : line;
      if (reference) referenceTitle = reference[1] === "(" ? ")" : reference[1]!;
      const tokens = /\\.|`+|<!--|-->|<\/?[A-Za-z][A-Za-z0-9-]*(?=[\t />]|$)|\]\(|[[\]()<>"']/g;
      for (let match = tokens.exec(text); match; match = tokens.exec(text)) {
        const token = match[0];
        if (token[0] === "\\" && (code || html)) {
          // Backslashes are literal in code spans and raw HTML, so rescan the escaped character.
          tokens.lastIndex = match.index + 1;
        } else if (referenceTitle) {
          if (token === referenceTitle) referenceTitle = null;
        } else if (code) {
          if (token[0] === "`" && token.length === code) code = 0;
        } else if (html === "comment") {
          if (token === "-->") html = null;
        } else if (html === "tag") {
          if (htmlQuote) {
            if (token === htmlQuote) htmlQuote = null;
          } else if (token === '"' || token === "'") htmlQuote = token;
          else if (token === ">") html = null;
        } else if (destinationDepth) {
          if (destinationEnd) {
            if (token === destinationEnd) destinationEnd = null;
            continue;
          }
          if (token === "<") destinationEnd = ">";
          if (
            (token === '"' || token === "'") &&
            (match.index === 0 || /\s/.test(text[match.index - 1]!))
          ) {
            destinationEnd = token;
          }
          if (token === "(" || token === "](") destinationDepth++;
          if (token === ")") destinationDepth--;
        } else if (token[0] === "`") {
          code = token.length;
        } else if (token === "<!--") {
          html = "comment";
        } else if (token.startsWith("<") && token.length > 1) {
          html = "tag";
        } else if (token === "[") {
          labelDepth++;
        } else if (labelDepth && (token === "]" || token === "](")) {
          labelDepth--;
          if (token === "](") destinationDepth = 1;
        }
      }
    },
  };
}

/** Keeps bounded excerpts on safe Markdown boundaries and gives tables and fences room for data. */
export function channelMarkdownPreview(body: string): string {
  const lines = completeLines(body);
  const last = lines.at(-1);
  if (
    last?.end === body.length &&
    normalFit(last, lines.length - 1) &&
    !lines.some((_, index) => tableStarts(lines, index) && tableRow(lines[index + 2 + TABLE_ROWS]))
  )
    return body;

  const inline = inlineBoundaries();
  let safeEnd = 0;
  let suffix = "";
  let introduction = false;
  let continuedParagraph = false;
  let math = "";

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    if (
      !extendedFit(line, index) ||
      (!normalFit(line, index) && !introduction && !continuedParagraph)
    ) {
      break;
    }
    if (!inline.isOpen() && !math) {
      const listFence = afterQuote(LIST_FENCE_BODY, line.text);
      if (listFence && (listFence[2]![0] === "~" || !listFence[3]!.includes("`"))) {
        // A tab advances to a tab stop, so a prefix holding one has no reliable width.
        const end = listFence[1]!.includes("\t")
          ? null
          : listFenceEnd(lines, index, listFence[1]!.length, listFence[2]!);
        if (end === null) break;
        index = end;
        safeEnd = lines[index]!.end;
        suffix = "";
        introduction = false;
        continuedParagraph = false;
        continue;
      }
      const marker = afterQuote(FENCE_BODY, line.text);
      const fence = marker && (marker[2]![0] === "~" || !marker[3]!.includes("`"));
      const table = tableStarts(lines, index);
      if (fence || table) {
        const boundary = fence
          ? fenceBoundary(lines, index, marker![1]!, marker![2]!)
          : tableBoundary(lines, index);
        if (!boundary) break;
        index = boundary.index;
        safeEnd = lines[index]!.end;
        suffix = boundary.suffix;
        introduction = false;
        continuedParagraph = false;
        if (suffix || (table && tableRow(lines[index + 1]))) break;
        continue;
      }
    }

    const mathMarker = !inline.isOpen() ? MATH_FENCE.exec(line.text)?.[1] : undefined;
    if (math) {
      if (!mathMarker || mathMarker.length < math.length) continue;
      math = "";
      introduction = false;
      continuedParagraph = false;
    } else if (mathMarker) {
      math = mathMarker;
      continue;
    } else {
      const continuesInline = inline.isOpen();
      inline.consume(line.text);
      if (inline.isOpen()) continue;
      if (!continuesInline && line.text.trim()) {
        const setext = SETEXT.test(lines[index + 1]?.text ?? "");
        if (HEADING.test(line.text) || setext || line.text.trimEnd().endsWith(":")) {
          introduction = true;
          if (setext && !HEADING.test(line.text)) index++;
          continue;
        }
      }
      if (!line.text.trim()) {
        continuedParagraph = false;
        if (introduction || !normalFit(line, index)) continue;
      } else {
        continuedParagraph ||= introduction;
        introduction = false;
      }
    }
    safeEnd = line.end;
    suffix = "";
  }
  return body.slice(0, safeEnd) + suffix;
}
