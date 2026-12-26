const TITLE_COMMENT = /<!--weave-title:([^>]*)-->\s*$/;
const MAX_TITLE_CHARS = 200;
const ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  "#39": "'",
  apos: "'",
  nbsp: " ",
};

const textOf = (html: string) =>
  html
    .replace(/<[^>]*>/g, " ")
    .replace(/&(#39|[a-z]+);/gi, (match, name: string) => ENTITIES[name.toLowerCase()] ?? match)
    .replace(/\s+/g, " ")
    .trim();

/**
 * Keeps the title a page was published under inside its file, where the library finds it. Last,
 * so it never precedes the doctype.
 */
export const withPageTitle = (html: string, title: string) =>
  `${html}\n<!--weave-title:${encodeURIComponent(title)}-->`;

/** A stored page's title and visible text. An older page is named by its own heading. */
export function readPageText(html: string): { readonly title: string; readonly text: string } {
  const body = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|svg|template)\b[\s\S]*?<\/\1\s*>/gi, " ");
  const text = textOf(body.replace(/<title\b[\s\S]*?<\/title\s*>/gi, " "));
  const published = TITLE_COMMENT.exec(html)?.[1];
  const title =
    (published === undefined ? "" : decodeURIComponent(published)) ||
    textOf(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(body)?.[1] ?? "") ||
    textOf(/<h[1-4]\b[^>]*>([\s\S]*?)<\/h[1-4]\s*>/i.exec(body)?.[1] ?? "") ||
    text.slice(0, 80);
  return { title: title.slice(0, MAX_TITLE_CHARS) || "Page", text };
}
