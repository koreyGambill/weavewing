/**
 * A private calendar link carries its access token in the path or query, so the full link is a
 * credential. Clients and logs get `maskCalendarFeedUrl`'s form only.
 */

/** The link to fetch: webcal and webcals become https; anything but http(s) is refused. */
export function normalizeCalendarFeedUrl(input: string): URL | undefined {
  const trimmed = input.trim();
  const mapped = trimmed.replace(/^webcals?:\/\//i, "https://");
  let url: URL;
  try {
    url = new URL(mapped);
  } catch {
    return undefined;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
  if (url.hostname === "") return undefined;
  return url;
}

/**
 * Scheme, host, and a short final file name such as `basic.ics`; the rest becomes `…`. Query,
 * fragment, user info, and path segments can each hold the token, so none of them survive.
 */
export function maskCalendarFeedUrl(url: URL): string {
  const segments = url.pathname.split("/").filter((segment) => segment !== "");
  const last = segments.at(-1);
  const showLast =
    last !== undefined &&
    last.length <= 24 &&
    /^[\w.-]+\.(ics|ical|ifb|icalendar)$/i.test(last) &&
    // A long digit or hex run in the name can itself be a token.
    !/[0-9a-f]{12,}/i.test(last);
  const tail = showLast
    ? segments.length > 1
      ? `/…/${last}`
      : `/${last}`
    : segments.length > 0
      ? "/…"
      : "";
  return `${url.protocol}//${url.host}${tail}`;
}
