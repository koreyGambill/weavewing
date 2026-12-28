/** What a page's view wants to load, as the platform reports it. */
export interface FeedPageRequest {
  readonly url: string;
  /** iOS names a tap `click`; Android names nothing and reports only navigations. */
  readonly navigationType?: string;
  readonly isTopFrame?: boolean;
}

/** The page's own text, or a jump within it. */
const OWN_DOCUMENT = /^about:blank(?:#|$)/;

/**
 * Only the page's own text loads. A web address that the reader tapped is asked about; one that the
 * page goes to by itself, or inside a frame, is refused without a word.
 */
export function feedPageRequest({ url, navigationType, isTopFrame }: FeedPageRequest): {
  readonly allow: boolean;
  readonly ask: string | null;
} {
  if (OWN_DOCUMENT.test(url)) return { allow: isTopFrame !== false, ask: null };
  const tapped = navigationType === "click" && /^https?:\/\//i.test(url);
  return { allow: false, ask: tapped ? url : null };
}

/**
 * Renames the tags that act on their own and that no content policy stops, such as a redirect or an
 * early connection. A tag exists only where the text has `<` before its name, so none slips through;
 * the renamed ones are unknown to the web view and do nothing.
 */
export const disarmedFeedPage = (html: string) =>
  html.replace(/<(?=(?:meta|link|base|iframe|frame|frameset|object|embed|portal|form)\b)/gi, "<x-");
