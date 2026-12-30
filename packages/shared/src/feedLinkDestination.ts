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

/** Whether the user may choose to open every link to this host directly. */
export const canRememberFeedHost = ({ url, warning }: FeedDestination) =>
  warning === null && url.startsWith("https://");

/** Whether a link opens without a question. `hosts` holds exact hosts, so no subdomain or port. */
export const opensDirectly = (destination: FeedDestination, hosts: ReadonlyArray<string>) =>
  canRememberFeedHost(destination) && hosts.includes(destination.host);

const SHOWN_URL_LIMIT = 300;
const TITLE_HOST_LIMIT = 48;

/**
 * The confirmation shown before a post opens a destination. The site that owns a host is named
 * by its last labels, so neither cut may hide them: `shown` keeps the whole authority, and a
 * long `title` keeps the host's end. `shortened` says `shown` dropped part of the URL.
 */
export function feedLinkPrompt({ url, host, warning }: FeedDestination) {
  const head = Math.max(180, url.indexOf("/", url.indexOf("//") + 2) + 1);
  const shortened = url.length > Math.max(SHOWN_URL_LIMIT, head + 100);
  return {
    title: host.length > TITLE_HOST_LIMIT ? `…${host.slice(1 - TITLE_HOST_LIMIT)}` : host,
    warning,
    shown: shortened ? `${url.slice(0, head)}…${url.slice(-100)}` : url,
    shortened,
  };
}

export const FEED_LINK_SHORTENED_NOTE = "The address is shortened here; Open uses all of it.";
