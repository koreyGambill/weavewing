import type { FileDiffMetadata } from "@pierre/diffs";
import type { DiffCommentView } from "@weave/client-runtime/comments";
import type { CommentId, DiffCommentAnchor } from "@weave/contracts";
import { isDiffCommentFile, resolveDiffCommentAnchor } from "@weave/shared/commentAnchors";

import { resolveFileDiffPath, resolveFileDiffPreviousPath } from "~/lib/diffRendering";
import { diffSideLines } from "~/reviewCommentContext";

/** A comment placed on lines of the file this view shows now. */
export interface PlacedDiffComment {
  readonly view: DiffCommentView;
  readonly side: DiffCommentAnchor["side"];
  readonly start: number;
  readonly end: number;
}

export interface DiffCommentPlacements {
  /** By the file's current path. */
  readonly byPath: ReadonlyMap<string, ReadonlyArray<PlacedDiffComment>>;
  /** Comments whose lines changed, or whose file or side no longer exists. */
  readonly outdated: ReadonlyArray<DiffCommentView>;
  /** Comments this view does not show: their file is missing or its diff skips their lines. */
  readonly unshown: ReadonlyArray<DiffCommentView>;
}

const sideLinesCache = new WeakMap<
  FileDiffMetadata,
  Map<string, ReturnType<typeof diffSideLines>>
>();

function cachedSideLines(fileDiff: FileDiffMetadata, side: DiffCommentAnchor["side"]) {
  let bySide = sideLinesCache.get(fileDiff);
  if (bySide === undefined) {
    bySide = new Map();
    sideLinesCache.set(fileDiff, bySide);
  }
  let lines = bySide.get(side);
  if (lines === undefined) {
    lines = diffSideLines(fileDiff, side);
    bySide.set(side, lines);
  }
  return lines;
}

/** A deleted file has no new side, and a new file no old side. */
const sideGone = (fileDiff: FileDiffMetadata, side: DiffCommentAnchor["side"]) =>
  (side === "new" && fileDiff.type === "deleted") || (side === "old" && fileDiff.type === "new");

/**
 * Places each comment on the file it was made on, by its text. A comment whose file is not in
 * `files` is outdated when `complete` says the view holds every file of the diff, and unshown
 * otherwise. A diff of hunks only cannot tell about lines it skips, so those comments are
 * unshown unless their whole range is shown and differs.
 */
export function placeDiffComments(
  views: ReadonlyArray<DiffCommentView>,
  files: ReadonlyArray<FileDiffMetadata>,
  complete: boolean,
): DiffCommentPlacements {
  const byPath = new Map<string, Array<PlacedDiffComment>>();
  const outdated: Array<DiffCommentView> = [];
  const unshown: Array<DiffCommentView> = [];
  for (const view of views) {
    const { anchor } = view;
    const file = files.find((candidate) =>
      isDiffCommentFile(anchor, {
        path: resolveFileDiffPath(candidate),
        previousPath: resolveFileDiffPreviousPath(candidate),
      }),
    );
    if (file === undefined) {
      (complete ? outdated : unshown).push(view);
      continue;
    }
    if (sideGone(file, anchor.side)) {
      outdated.push(view);
      continue;
    }
    const lines = cachedSideLines(file, anchor.side);
    const placement = resolveDiffCommentAnchor(anchor, lines);
    if (placement.status === "outdated") {
      const shown = new Set(lines.map((line) => line.number));
      let wholeRangeShown = true;
      for (let line = anchor.start; line <= anchor.end; line++)
        if (!shown.has(line)) wholeRangeShown = false;
      (wholeRangeShown || !file.isPartial ? outdated : unshown).push(view);
      continue;
    }
    const path = resolveFileDiffPath(file);
    const placed = byPath.get(path) ?? [];
    placed.push({ view, side: anchor.side, start: placement.start, end: placement.end });
    byPath.set(path, placed);
  }
  return { byPath, outdated, unshown };
}

const MARK = "data-weave-comment";
const MARKER = "data-weave-comment-marker";
const FIRST = "data-weave-comment-first";

/** Paints commented rows and their markers inside a diff's shadow root. */
export const DIFF_COMMENT_CSS = `
[${MARK}][data-line] {
  --diffs-line-bg: color-mix(in srgb, var(--diffs-computed-diff-line-bg, var(--code-background)) 82%, var(--primary)) !important;
  cursor: pointer;
}
[${MARK}="resolved"][data-line] {
  --diffs-line-bg: color-mix(in srgb, var(--diffs-computed-diff-line-bg, var(--code-background)) 94%, var(--muted-foreground)) !important;
}
[${MARK}="active"][data-line] {
  --diffs-line-bg: color-mix(in srgb, var(--diffs-computed-diff-line-bg, var(--code-background)) 74%, var(--primary)) !important;
}
[${MARK}][data-column-number] {
  box-shadow: inset 2px 0 0 color-mix(in srgb, var(--primary) 70%, transparent);
}
[${MARK}="resolved"][data-column-number] {
  box-shadow: inset 2px 0 0 color-mix(in srgb, var(--muted-foreground) 50%, transparent);
}
[${MARKER}][data-line] {
  position: relative;
}
[${MARKER}][data-line]::after {
  content: attr(${MARKER});
  position: absolute;
  inset-block-start: 50%;
  inset-inline-end: 8px;
  transform: translateY(-50%);
  padding: 0 5px;
  border: 1px solid color-mix(in srgb, var(--primary) 55%, transparent);
  border-radius: 4px;
  background: var(--background);
  color: var(--primary);
  font: 500 10px/15px var(--font-sans, system-ui);
  font-variant-numeric: tabular-nums;
  pointer-events: none;
}
[${MARKER}][${MARK}="resolved"][data-line]::after {
  border-color: var(--border);
  color: var(--muted-foreground);
}
[${MARKER}][data-weave-comment-updated][data-line]::after {
  border-color: var(--primary);
  background: var(--primary);
  color: var(--primary-foreground);
}
`;

/** The line a row shows on `side`, or null when the row belongs to the other side. */
function rowLine(row: HTMLElement, side: DiffCommentAnchor["side"]): number | null {
  const type = row.dataset.lineType ?? "";
  const line = Number(row.dataset.line);
  const alt = row.dataset.altLine === undefined ? null : Number(row.dataset.altLine);
  if (type === "change-deletion") return side === "old" ? line : null;
  if (type === "change-addition") return side === "new" ? line : null;
  // Unchanged rows carry their own column's number, with the other side's as the alternate.
  const oldColumn = row.closest("[data-deletions]") !== null;
  return (side === "old") === oldColumn ? line : alt;
}

export interface DiffCommentMarkState {
  readonly activeId: CommentId | null;
  readonly unseen: ReadonlySet<CommentId>;
}

/**
 * Marks the rows of one file's container: a tint on commented rows, a bar on their numbers and a
 * marker on each comment's first line. Rows the virtualizer recreates are marked again on the
 * next render.
 */
export function markDiffCommentRows(
  container: HTMLElement,
  placed: ReadonlyArray<PlacedDiffComment>,
  state: DiffCommentMarkState,
): void {
  const root = container.shadowRoot ?? container;
  for (const element of root.querySelectorAll<HTMLElement>(`[${MARK}]`)) {
    element.removeAttribute(MARK);
    element.removeAttribute(MARKER);
    element.removeAttribute(FIRST);
    element.removeAttribute("data-weave-comment-ids");
    element.removeAttribute("data-weave-comment-updated");
  }
  if (placed.length === 0) return;
  // Comments by the side and line they cover, so each row is one lookup.
  const byLine = new Map<string, Array<PlacedDiffComment>>();
  for (const item of placed)
    for (let line = item.start; line <= item.end; line++) {
      const key = `${item.side}:${line}`;
      const list = byLine.get(key) ?? [];
      list.push(item);
      byLine.set(key, list);
    }
  const gutters = new Map<string, HTMLElement>();
  for (const gutter of root.querySelectorAll<HTMLElement>(
    "[data-column-number][data-line-index]",
  )) {
    const code = gutter.closest("[data-code]");
    gutters.set(
      `${code === null ? "" : code.hasAttribute("data-deletions") ? "old" : "new"}:${gutter.dataset.lineIndex}`,
      gutter,
    );
  }
  for (const row of root.querySelectorAll<HTMLElement>("[data-line]")) {
    const hits: Array<PlacedDiffComment> = [];
    const firsts: Array<PlacedDiffComment> = [];
    for (const side of ["new", "old"] as const) {
      const line = rowLine(row, side);
      if (line === null) continue;
      for (const item of byLine.get(`${side}:${line}`) ?? []) {
        hits.push(item);
        if (item.start === line) firsts.push(item);
      }
    }
    if (hits.length === 0) continue;
    const mark = hits.some((item) => item.view.comment.id === state.activeId)
      ? "active"
      : hits.every((item) => item.view.comment.state === "resolved")
        ? "resolved"
        : "open";
    const code = row.closest("[data-code]");
    const gutter = gutters.get(
      `${code === null ? "" : code.hasAttribute("data-deletions") ? "old" : "new"}:${row.dataset.lineIndex}`,
    );
    for (const element of gutter === undefined ? [row] : [row, gutter]) {
      element.setAttribute(MARK, mark);
      element.setAttribute(
        "data-weave-comment-ids",
        hits.map((item) => item.view.comment.id).join(" "),
      );
      if (firsts.length > 0) {
        element.setAttribute(FIRST, firsts.map((item) => item.view.comment.id).join(" "));
        element.setAttribute(
          MARKER,
          firsts.length === 1 ? `#${firsts[0]!.view.number}` : `${firsts.length}`,
        );
        if (firsts.some((item) => state.unseen.has(item.view.comment.id)))
          element.setAttribute("data-weave-comment-updated", "");
      }
    }
  }
}

/** The comments under a click inside a diff, newest last, or none. */
export function clickedDiffComments(event: Event): ReadonlyArray<CommentId> {
  for (const target of event.composedPath()) {
    if (!(target instanceof HTMLElement)) continue;
    const ids = target.getAttribute("data-weave-comment-ids");
    if (ids !== null) return ids.split(" ") as Array<CommentId>;
  }
  return [];
}

/** The row a comment's first line shows in, among the given file containers. */
export function findDiffCommentRow(
  containers: Iterable<HTMLElement>,
  commentId: CommentId,
): HTMLElement | null {
  for (const container of containers) {
    const root = container.shadowRoot ?? container;
    const row = root.querySelector<HTMLElement>(`[data-line][${FIRST}~="${commentId}"]`);
    if (row !== null && row.isConnected) return row;
  }
  return null;
}
