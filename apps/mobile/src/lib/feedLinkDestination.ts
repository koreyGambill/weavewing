const invisible = /[\p{Cf}͏︀-️\u{E0100}-\u{E01EF}]/u;

export function parseFeedDestination(value: string | undefined) {
  if (!value || !/^https?:\/\//i.test(value)) return null;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    const host = parsed.host;
    const hostname = parsed.hostname;
    if (!hostname) return null;
    const authority = value.slice(value.indexOf("//") + 2).split(/[/?#]/, 1)[0] ?? "";
    return {
      url: parsed.href,
      host,
      needsConfirmation:
        invisible.test(value) ||
        Boolean(parsed.username || parsed.password) ||
        /[@\u0080-\u{10FFFF}]/u.test(authority) ||
        hostname.startsWith("[") ||
        /^\d+(?:\.\d+){3}$/.test(hostname) ||
        /(?:^|\.)xn--/i.test(hostname),
    };
  } catch {
    return null;
  }
}

export type FeedDestination = NonNullable<ReturnType<typeof parseFeedDestination>>;

/**
 * Whether opening a tapped link needs the user to confirm its destination first.
 * A link skips confirmation only when every visible label is the destination URL
 * itself, written in printable ASCII, so what the reader saw is what opens.
 */
export function confirmFeedDestination(destination: FeedDestination, labels: readonly string[]) {
  return (
    destination.needsConfirmation ||
    labels.length === 0 ||
    labels.some((label) => {
      const text = label.trim();
      return !/^[\x21-\x7E]+$/.test(text) || parseFeedDestination(text)?.url !== destination.url;
    })
  );
}

export function revealFeedLinkControls(value: string) {
  return value.replace(
    /\p{Cf}/gu,
    (char) => `[U+${char.codePointAt(0)!.toString(16).toUpperCase()}]`,
  );
}
