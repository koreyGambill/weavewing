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

/** How tall a tile shows its mock: the page's own height, kept between the frame limits. */
export function tileMockHeight(size: MockSize | undefined): number {
  if (size === undefined) return TILE_MOCK_INITIAL_HEIGHT;
  return Math.min(TILE_MOCK_MAX_HEIGHT, Math.max(HTML_RENDER_MIN_HEIGHT, Math.ceil(size.height)));
}

/** Whether a tile cuts off part of its mock, so the reader knows to expand it. */
export function tileMockCut(size: MockSize | undefined, tileWidth: number): boolean {
  if (size === undefined) return false;
  return size.height > TILE_MOCK_MAX_HEIGHT || (tileWidth > 0 && size.width > tileWidth + 1);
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
  return {
    columns: gridColumns(input.width),
    start: step.index * perPage,
    end: Math.min(input.optionCount, (step.index + 1) * perPage),
    paged: input.optionCount > perPage,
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
