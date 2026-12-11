import { designGridSvg } from "@weave/contracts";

const GRID_TILE_MIN_WIDTH = 88;
const GRID_TILE_GAP = 8;
export const GRID_PAGE_ROWS = 3;

/** How many grid tiles fit across `width`, never fewer than one. */
export const gridColumns = (width: number): number =>
  Math.max(1, Math.floor((width + GRID_TILE_GAP) / (GRID_TILE_MIN_WIDTH + GRID_TILE_GAP)));

const SVG_ROOT = /^(\s*<svg\b)([^>]*)>/i;
const THEME_VARIABLE = /var\(\s*(--[\w-]+)\s*(?:,[^)]*)?\)/g;

/**
 * A grid option's drawing as an image URL, with theme variables resolved and `currentColor` set to
 * the theme's text color. An SVG shown as an image runs no script and loads nothing, so the agent's
 * markup needs no sanitizing; it only needs the namespace an image requires.
 */
export function gridDrawingUrl(
  template: string | undefined,
  drawing: string,
  variables: Readonly<Record<string, string>>,
): string {
  const themed = designGridSvg(template, drawing).replace(
    THEME_VARIABLE,
    (match, name: string) => variables[name] ?? match,
  );
  const ink = variables["--foreground"];
  const svg = themed.replace(SVG_ROOT, (_root, open: string, attributes: string) => {
    const namespace = /\sxmlns\s*=/.test(attributes) ? "" : ' xmlns="http://www.w3.org/2000/svg"';
    const style = ink === undefined ? "" : `<style>:root{color:${ink}}</style>`;
    return `${open}${namespace}${attributes}>${style}`;
  });
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
