const invisible = /[\p{Cf}\u034F\uFE00-\uFE0F\u{E0100}-\u{E01EF}]/u;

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
        /[@\u0080-\uFFFF]/u.test(authority) ||
        hostname.startsWith("[") ||
        /^\d+(?:\.\d+){3}$/.test(hostname) ||
        /(?:^|\.)xn--/i.test(hostname),
    };
  } catch {
    return null;
  }
}

export type FeedDestination = NonNullable<ReturnType<typeof parseFeedDestination>>;

export function confirmFeedDestination(destination: FeedDestination, labels: readonly string[]) {
  return (
    destination.needsConfirmation ||
    labels.length === 0 ||
    labels.some((label) => {
      if (invisible.test(label)) return true;
      const addresses = label.matchAll(
        /\[[a-f\d:]+\](?::\d+)?|[\p{L}\d-]+(?:[.。．｡][\p{L}\d-]+)*(?::\d+)?/giu,
      );
      for (const [address] of addresses) {
        const normalized = address.replace(/[。．｡]/gu, ".");
        const name = normalized.replace(/:\d+$/, "");
        if (
          !name.startsWith("[") &&
          !/\.[\p{L}][\p{L}\d-]*$/u.test(name) &&
          !/^\d+(?:\.\d+){3}$/.test(name)
        )
          continue;
        const host = parseFeedDestination(`https://${normalized}`)?.host;
        if (host?.replace(/\.$/, "") !== destination.host.replace(/\.$/, "")) return true;
      }
      return false;
    })
  );
}

export function revealFeedLinkControls(value: string) {
  return value.replace(
    /\p{Cf}/gu,
    (char) => `[U+${char.codePointAt(0)!.toString(16).toUpperCase()}]`,
  );
}
