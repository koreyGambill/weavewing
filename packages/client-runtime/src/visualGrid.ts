import { designGridSvg } from "@weave/contracts";

const GRID_TILE_MIN_WIDTH = 88;
const GRID_TILE_GAP = 8;
export const GRID_PAGE_ROWS = 3;

/** How many grid tiles fit across `width`, never fewer than one. */
export const gridColumns = (width: number): number =>
  Math.max(1, Math.floor((width + GRID_TILE_GAP) / (GRID_TILE_MIN_WIDTH + GRID_TILE_GAP)));

const SVG_ROOT = /^(\s*<svg\b)([^>]*?)(\/?)>/i;
const THEME_VARIABLE = /var\(\s*(--[\w-]+)\s*(?:,[^)]*)?\)/g;
const SVG_PAINT = /\s(?:fill|stroke)\s*=\s*(["'])([\s\S]*?)\1/gi;
const SVG_STYLED_PAINT =
  /\s(?:style|class|color)\s*=|<(?:style|image|foreignObject|linearGradient|radialGradient|pattern|filter|animate|set)\b/i;

function isDarkPaint(paint: string) {
  const value = paint.trim().toLowerCase();
  if (value === "none" || value === "transparent" || value === "black") return true;
  if (/^rgb\(\s*0(?:\s*,\s*|\s+)0(?:\s*,\s*|\s+)0\s*\)$/.test(value)) return true;
  const hex = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/.test(value) ? value.slice(1) : "";
  const channels = hex.length === 3 ? [...hex].map((digit) => digit + digit) : hex.match(/../g);
  // Every channel, so ink with a tint, such as #111827, counts as dark too.
  return channels?.every((channel) => Number.parseInt(channel, 16) <= 0x44) ?? false;
}

/** A light surface for fixed dark ink. Leave authored styles, colored paint and theme-aware ink alone. */
export function gridDrawingBackground(
  template: string | undefined,
  drawing: string,
  appearance: "light" | "dark",
): string | undefined {
  if (appearance !== "dark") return undefined;
  const svg = designGridSvg(template, drawing);
  if (!SVG_ROOT.test(svg) || SVG_STYLED_PAINT.test(svg)) return undefined;
  for (const [, , paint] of svg.matchAll(SVG_PAINT)) {
    if (paint === undefined || !isDarkPaint(paint)) return undefined;
  }
  return "#f3f4f6";
}

const escapeXml = (value: string): string =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

/**
 * A grid option's drawing as SVG markup, with theme variables resolved and `currentColor` set to
 * the theme's text color, or null when the drawing does not start with `<svg>`. Shown as an image,
 * it runs no script and loads nothing, so the agent's markup needs no sanitizing; it only needs the
 * namespace an image requires.
 */
export function gridDrawingSvg(
  template: string | undefined,
  drawing: string,
  variables: Readonly<Record<string, string>>,
): string | null {
  const raw = designGridSvg(template, drawing);
  if (!SVG_ROOT.test(raw)) return null;
  const themed = raw.replace(THEME_VARIABLE, (match, name: string) => {
    const value = Object.hasOwn(variables, name) ? variables[name] : undefined;
    return value === undefined ? match : escapeXml(value);
  });
  const ink = Object.hasOwn(variables, "--foreground") ? variables["--foreground"] : undefined;
  return themed.replace(SVG_ROOT, (_root, open: string, attributes: string, selfClose: string) => {
    const namespace = /\sxmlns\s*=/.test(attributes) ? "" : ' xmlns="http://www.w3.org/2000/svg"';
    if (selfClose === "/") return `${open}${namespace}${attributes}/>`;
    const style = ink === undefined ? "" : `<style>:root{color:${escapeXml(ink)}}</style>`;
    return `${open}${namespace}${attributes}>${style}`;
  });
}

/** `gridDrawingSvg` as an image URL. */
export function gridDrawingUrl(
  template: string | undefined,
  drawing: string,
  variables: Readonly<Record<string, string>>,
): string | null {
  const svg = gridDrawingSvg(template, drawing, variables);
  return svg === null ? null : `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
