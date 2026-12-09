const invisible = /[\p{Cf}͏︀-️\u{E0100}-\u{E01EF}]/gu;

/**
 * Parses an http or https link from a post. `url` is the exact string to open, with any
 * invisible characters percent-encoded so it reads as it opens; `warning` is one sentence
 * describing a structurally suspicious destination, or null.
 */
export function parseFeedDestination(value: string | undefined) {
  if (!value || !/^https?:\/\//i.test(value)) return null;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    const { host, hostname } = parsed;
    if (!hostname) return null;
    const authority = value.slice(value.indexOf("//") + 2).split(/[/?#]/, 1)[0] ?? "";
    const warning =
      parsed.username || parsed.password || authority.includes("@")
        ? "This address contains sign-in information."
        : value.search(invisible) !== -1
          ? "This address contains invisible characters."
          : /[\u0080-\u{10FFFF}]/u.test(authority) || /(?:^|\.)xn--/i.test(hostname)
            ? "This address uses international characters that can imitate another site."
            : hostname.startsWith("[") || /^\d+(?:\.\d+){3}$/.test(hostname)
              ? "This address is a numeric IP address, not a site name."
              : null;
    const encode = (text: string) => text.replace(invisible, encodeURIComponent);
    return { url: encode(parsed.href), host: encode(host), warning };
  } catch {
    return null;
  }
}

export type FeedDestination = NonNullable<ReturnType<typeof parseFeedDestination>>;

export function revealFeedLinkControls(value: string) {
  return value.replace(
    /\p{Cf}/gu,
    (char) => `[U+${char.codePointAt(0)!.toString(16).toUpperCase()}]`,
  );
}
