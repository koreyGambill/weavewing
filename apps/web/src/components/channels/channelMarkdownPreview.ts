const PREVIEW_CHARACTERS = 600;
const PREVIEW_LINES = 8;
const FENCE = /^((?: {0,3}>[ \t]?)* {0,3})(`{3,}|~{3,})(.*)$/;

/** Keeps complete Markdown lines within the preview budget and closes a truncated code fence. */
export function channelMarkdownPreview(body: string): string {
  if (
    body.length <= PREVIEW_CHARACTERS &&
    body.split(/\r\n|\r|\n/, PREVIEW_LINES + 1).length <= PREVIEW_LINES
  ) {
    return body;
  }

  // Look past the budget only far enough to recognize a complete line ending.
  const prefix = body.slice(0, PREVIEW_CHARACTERS + 2);
  let safeEnd = 0;
  let closing = "";
  let fence: { indent: string; marker: string } | null = null;
  let labelDepth = 0;
  let destinationDepth = 0;
  let destinationEnd: string | null = null;
  let lines = 0;

  for (const match of prefix.matchAll(/([^\r\n]*)(\r\n|\r|\n|$)/g)) {
    const end = match.index + match[0].length;
    if (match[0] === "" || ++lines > PREVIEW_LINES) break;
    if (end > PREVIEW_CHARACTERS || (!match[2] && end < body.length)) break;
    if (end === body.length) return body;
    const line = match[1]!;
    const marker = FENCE.exec(line);
    if (fence) {
      if (
        marker &&
        marker[1] === fence.indent &&
        marker[2]![0] === fence.marker[0] &&
        marker[2]!.length >= fence.marker.length &&
        !marker[3]!.trim()
      ) {
        fence = null;
      }
    } else if (marker && (marker[2]![0] === "~" || !marker[3]!.includes("`"))) {
      fence = { indent: marker[1]!, marker: marker[2]! };
      labelDepth = 0;
      destinationDepth = 0;
      destinationEnd = null;
    } else if (!line.trim()) {
      labelDepth = 0;
      destinationDepth = 0;
      destinationEnd = null;
    } else {
      for (const match of line.matchAll(/\\.|\]\(|[[\]()<>"']/g)) {
        const token = match[0];
        if (destinationDepth) {
          if (destinationEnd) {
            if (token === destinationEnd) destinationEnd = null;
            continue;
          }
          if (token === "<") destinationEnd = ">";
          if (
            (token === '"' || token === "'") &&
            (match.index === 0 || /\s/.test(line[match.index - 1]!))
          ) {
            destinationEnd = token;
          }
          if (token === "(" || token === "](") destinationDepth++;
          if (token === ")") destinationDepth--;
        } else if (token === "[") {
          labelDepth++;
        } else if (labelDepth && (token === "]" || token === "](")) {
          labelDepth--;
          if (token === "](") destinationDepth = 1;
        }
      }
    }
    // A link label or destination can continue across a line break.
    if (labelDepth || destinationDepth) continue;
    const suffix = fence ? fence.indent + fence.marker : "";
    if (end + suffix.length <= PREVIEW_CHARACTERS) {
      safeEnd = end;
      closing = suffix;
    }
  }
  return body.slice(0, safeEnd) + closing;
}
