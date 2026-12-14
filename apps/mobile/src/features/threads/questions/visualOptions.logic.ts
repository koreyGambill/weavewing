import { designStep } from "@weave/client-runtime/design-groups";
import { GRID_PAGE_ROWS, gridColumns } from "@weave/client-runtime/visual-grid";
import { HTML_RENDER_MIN_HEIGHT } from "@weave/shared/htmlRender";
import type { XmlAST } from "react-native-svg";

/** What a tile's picture takes until its page reports its own height. */
const TILE_MOCK_INITIAL_HEIGHT = 200;
/** The tallest a tile's picture grows; a taller mock shows its top, and Expand shows it all. */
const TILE_MOCK_MAX_HEIGHT = 320;

/** A mock page's own layout size, as it reported it. */
export interface MockSize {
  readonly height: number;
  readonly width: number;
}

// Below this a mock's text stops being readable, so a wider mock is cut at the side instead.
const TILE_MOCK_MIN_SCALE = 0.5;

/**
 * How a tile shows its mock. A mock that fits shows at true size; one drawn wider than the tile
 * lays out at its own width and shrinks to fit, never below half size. A tall one shows its top,
 * and the note says so, as it does when the mock is shrunk.
 */
export function tileMockLayout(size: MockSize | undefined, tileWidth: number) {
  const layoutWidth = Math.max(tileWidth, size?.width ?? 0);
  const fitScale = tileWidth > 0 && layoutWidth > 0 ? tileWidth / layoutWidth : 1;
  const scale = Math.max(TILE_MOCK_MIN_SCALE, fitScale);
  if (size === undefined)
    return {
      layoutWidth,
      scale: 1,
      layoutHeight: TILE_MOCK_INITIAL_HEIGHT,
      frameHeight: TILE_MOCK_INITIAL_HEIGHT,
      note: null,
    };
  const shownHeight = size.height * scale;
  const frameHeight = Math.ceil(
    Math.min(TILE_MOCK_MAX_HEIGHT, Math.max(HTML_RENDER_MIN_HEIGHT, shownHeight)),
  );
  const cut = shownHeight > TILE_MOCK_MAX_HEIGHT || scale > fitScale;
  const percent = Math.round(scale * 100);
  return {
    layoutWidth,
    scale,
    layoutHeight: Math.max(size.height, frameHeight / scale),
    frameHeight,
    note: cut ? "Partly shown" : percent === 100 ? null : `Shown at ${percent}%`,
  };
}

/**
 * One page of a grid question's options at `width`. `anchor` is the index of an option the page
 * must hold, so a pick stays in view when a rotation or larger text changes the page size.
 */
export function gridPage(input: {
  readonly optionCount: number;
  readonly width: number;
  readonly anchor: number;
}) {
  const perPage = gridColumns(input.width) * GRID_PAGE_ROWS;
  const step = designStep(
    Math.ceil(input.optionCount / perPage),
    Math.floor(input.anchor / perPage),
  );
  const columns = gridColumns(input.width);
  const start = step.index * perPage;
  const end = Math.min(input.optionCount, (step.index + 1) * perPage);
  const paged = input.optionCount > perPage;
  // A paged grid keeps every page three rows deep, so its controls stay put on the last page.
  const rowCount = paged ? GRID_PAGE_ROWS : Math.ceil((end - start) / columns);
  // Each cell names its slot on the page, so empty slots have keys of their own.
  const rows = Array.from({ length: rowCount }, (_, row) => ({
    slot: start + row * columns,
    cells: Array.from({ length: columns }, (_, column) => {
      const slot = start + row * columns + column;
      return { slot, index: slot < end ? slot : null };
    }),
  }));
  return {
    rows,
    start,
    end,
    paged,
    label: step.label,
    previous: step.previous === null ? null : step.previous * perPage,
    next: step.next === null ? null : step.next * perPage,
  };
}

/** What a grid says it has picked: the title when one, else the count, with every title listed. */
export function gridPickedSummary(titles: ReadonlyArray<string>): string {
  if (titles.length === 0) return "0 picked";
  if (titles.length === 1) return `Picked: ${titles[0]}`;
  return `${titles.length} picked: ${titles.join(", ")}`;
}

// An agent's drawing shows as a picture: it may draw, but it loads and runs nothing.
const LOADING_ELEMENTS = new Set(["image", "feImage", "foreignObject", "script"]);

/** `node` with every element that could load or run something removed, at any depth. */
export function withoutLoadingElements(node: XmlAST): XmlAST {
  node.children = node.children.filter(
    (child) => typeof child === "string" || !LOADING_ELEMENTS.has(child.tag),
  );
  for (const child of node.children) if (typeof child !== "string") withoutLoadingElements(child);
  return node;
}

const PLAIN_LENGTH = /^\s*(\d+(?:\.\d+)?)\s*(?:px)?\s*$/;

function pixelLength(value: unknown) {
  const length = typeof value === "string" ? Number(PLAIN_LENGTH.exec(value)?.[1]) : value;
  return typeof length === "number" && Number.isFinite(length) && length > 0 ? length : undefined;
}

/**
 * `node` given a viewBox from its own width and height when it has none, so a drawing sized in
 * pixels scales into its tile as an image does instead of drawing at its corner.
 */
export function withDrawingViewBox(node: XmlAST): XmlAST {
  const { width, height, viewBox } = node.props;
  if (viewBox !== undefined) return node;
  const w = pixelLength(width);
  const h = pixelLength(height);
  if (w !== undefined && h !== undefined) node.props.viewBox = `0 0 ${w} ${h}`;
  return node;
}
