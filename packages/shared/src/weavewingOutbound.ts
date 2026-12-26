/**
 * Weavewing outbound policy: the app never contacts a third party on its own, while
 * user actions (links, connectors, gh, providers, the browser panel) keep working.
 * Guarded by apps/web/src/weavewingOutbound.test.ts.
 */

/** The host a rendered URL would contact, or null for data:, blob: and other local sources. */
export function remoteMediaHost(uri: string): string | null {
  try {
    const url = new URL(uri.startsWith("//") ? `https:${uri}` : uri);
    return url.protocol === "http:" || url.protocol === "https:" ? url.host : null;
  } catch {
    return null;
  }
}

/**
 * Fetch directives for agent HTML (html_render pages, previewed .html files). Inline
 * script, style and data: or blob: media work; subresources cannot leave the page.
 * CSP cannot stop the page navigating itself: see agentHtmlNavigationBlocked.
 */
export const OFFLINE_HTML_CSP =
  "default-src 'none'; script-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob:; " +
  "style-src 'self' 'unsafe-inline' data:; img-src 'self' data: blob:; font-src 'self' data:; " +
  "media-src 'self' data: blob:; worker-src blob:; form-action 'none'";

/** No popups or top navigation; links go through the html_render link bridge. */
export const AGENT_HTML_SANDBOX = "allow-scripts allow-forms allow-downloads";

/** The thread segment of a feed page's attachment id. No thread has it. */
export const FEED_PAGE_OWNER = "feed_page";

/** Whether an attachment file is a feed post's page, which runs no script anywhere. */
export const isFeedPageFile = (path: string) =>
  (path.split(/[\\/]/).at(-1) ?? "").startsWith(`${FEED_PAGE_OWNER}-`);

/** What a feed page may use: inline style and embedded pictures and fonts, no script or address. */
export const FEED_PAGE_CSP =
  "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; form-action 'none'; base-uri 'none'";

/**
 * A feed page's frame. The app reads the page's height and its links itself, which needs the app's
 * origin, so this must never gain `allow-scripts`: a script there could act as the user.
 */
export const FEED_PAGE_SANDBOX = "allow-same-origin";

const ASSET_ROUTE = "/api/assets/";

/** Whether an asset-route page (agent HTML) may not navigate its frame to `target`; desktop enforces it. */
export function agentHtmlNavigationBlocked(frameUrl: string, target: string): boolean {
  let frame: URL;
  try {
    frame = new URL(frameUrl);
  } catch {
    return false;
  }
  if (!frame.pathname.startsWith(ASSET_ROUTE) || target === "about:blank") return false;
  try {
    const url = new URL(target);
    return url.origin !== frame.origin || !url.pathname.startsWith(ASSET_ROUTE);
  } catch {
    return true;
  }
}

/**
 * The web app document's own frame-src: the browser checks every navigation of a child
 * frame against it, so agent HTML cannot navigate its frame to another origin. Frames
 * from a remote environment on another origin are blocked too.
 */
export const WEB_APP_FRAME_CSP = "frame-src 'self'";

/** Build-time telemetry exporters a Weavewing build never bakes in; runtime env still enables them. */
export const UNBAKED_TELEMETRY_ENV_KEYS = [
  "WEAVE_MOBILE_OTLP_TRACES_URL",
  "WEAVE_MOBILE_OTLP_TRACES_DATASET",
  "WEAVE_MOBILE_OTLP_TRACES_TOKEN",
  "EXPO_PUBLIC_OTLP_TRACES_URL",
  "EXPO_PUBLIC_OTLP_TRACES_DATASET",
  "EXPO_PUBLIC_OTLP_TRACES_TOKEN",
] as const;
