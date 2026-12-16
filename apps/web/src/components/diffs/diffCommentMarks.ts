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
  /** Comments whose lines no longer fit their file, or whose file left the diff. */
  readonly outdated: ReadonlyArray<DiffCommentView>;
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

/**
 * Places each comment on the file it was made on, by its text. A comment whose file is not in
 * `files` is outdated only when `complete` says the view holds every file of the diff.
 */
export function placeDiffComments(
  views: ReadonlyArray<DiffCommentView>,
  files: ReadonlyArray<FileDiffMetadata>,
  complete: boolean,
): DiffCommentPlacements {
  const byPath = new Map<string, Array<PlacedDiffComment>>();
  const outdated: Array<DiffCommentView> = [];
  for (const view of views) {
    const file = files.find((candidate) =>
      isDiffCommentFile(view.anchor, {
        path: resolveFileDiffPath(candidate),
        previousPath: resolveFileDiffPreviousPath(candidate),
      }),
    );
    if (file === undefined) {
      if (complete) outdated.push(view);
      continue;
    }
    const lines = cachedSideLines(file, view.anchor.side);
    const placement = resolveDiffCommentAnchor(view.anchor, lines);
    if (placement.status === "outdated") {
      // A diff of hunks only says nothing about lines it does not show.
      const shown = lines.some(
        (line) => line.number >= view.anchor.start && line.number <= view.anchor.end,
      );
      if (shown || !file.isPartial) outdated.push(view);
      continue;
    }
    const path = resolveFileDiffPath(file);
    const placed = byPath.get(path) ?? [];
    placed.push({ view, side: view.anchor.side, start: placement.start, end: placement.end });
    byPath.set(path, placed);
  }
  return { byPath, outdated };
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
  for (const row of root.querySelectorAll<HTMLElement>("[data-line]")) {
    const hits = placed.filter((item) => {
      const line = rowLine(row, item.side);
      return line !== null && line >= item.start && line <= item.end;
    });
    if (hits.length === 0) continue;
    const firsts = hits.filter((item) => rowLine(row, item.side) === item.start);
    const mark = hits.some((item) => item.view.comment.id === state.activeId)
      ? "active"
      : hits.every((item) => item.view.comment.state === "resolved")
        ? "resolved"
        : "open";
    const code = row.closest("[data-code]") ?? root;
    const gutter = code.querySelector<HTMLElement>(
      `[data-column-number][data-line-index="${row.dataset.lineIndex}"]`,
    );
    for (const element of gutter === null ? [row] : [row, gutter]) {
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
