const EXCERPT_GRAPHEMES = 40;
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** The answer's opening words on one line, so the chip shows what a page button staged. */
export function pageAnswerExcerpt(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  const parts = Array.from(graphemes.segment(line), (part) => part.segment);
  return parts.length > EXCERPT_GRAPHEMES
    ? `${parts.slice(0, EXCERPT_GRAPHEMES).join("").trimEnd()}…`
    : line;
}

/** A page answer chip's label: the answer's excerpt, then the page title unless the excerpt names it. */
export function pageAnswerChipLabel(record: { readonly title: string; readonly text: string }) {
  const excerpt = pageAnswerExcerpt(record.text);
  const title = record.title.trim();
  return title === "" || excerpt.toLocaleLowerCase().includes(title.toLocaleLowerCase())
    ? `“${excerpt}”`
    : `“${excerpt}” · ${title}`;
}
