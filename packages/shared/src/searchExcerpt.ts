/** What a narrow row shows before it cuts a line. */
const VISIBLE = 32;
const LEAD = 9;

/** `text` as one line, the form a search compares and shows. */
export const searchLine = (text: string) => text.replace(/\s+/g, " ").trim();

/**
 * `text` in one line. When its first match of the lower-case `query` stands too far back for a
 * narrow row, the line starts at a word shortly before the match.
 */
export function searchExcerpt(text: string, query: string) {
  const line = searchLine(text);
  const at = line.toLowerCase().indexOf(query);
  if (at + query.length <= VISIBLE) return line;
  const word = line.indexOf(" ", at - LEAD - 1) + 1;
  return `…${line.slice(word > 0 && word <= at ? word : at)}`;
}
