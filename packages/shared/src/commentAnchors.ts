import {
  DIFF_COMMENT_CONTEXT_LINES,
  DIFF_COMMENT_CONTEXT_MAX_LENGTH,
  DIFF_COMMENT_LINES_MAX_LENGTH,
  type DiffCommentAnchor,
} from "@weave/contracts";

/** A numbered line one side of a diff can show, ascending by number. */
export interface DiffSideLine {
  readonly number: number;
  readonly text: string;
}

/** Where a diff comment sits on a revision, or that it no longer fits anywhere. */
export type DiffCommentPlacement =
  | { readonly status: "placed"; readonly start: number; readonly end: number }
  | { readonly status: "outdated" };

const splitLines = (text: string): ReadonlyArray<string> => (text === "" ? [] : text.split("\n"));

const sameLine = (left: string | undefined, right: string) =>
  left !== undefined && left.trimEnd() === right.trimEnd();

const clipFromEnd = (lines: ReadonlyArray<string>, max: number) => {
  const kept: Array<string> = [];
  let used = 0;
  for (let index = lines.length - 1; index >= 0; index--) {
    const line = lines[index]!;
    if (used + line.length + 1 > max) break;
    kept.unshift(line);
    used += line.length + 1;
  }
  return kept.join("\n");
};

const clipFromStart = (lines: ReadonlyArray<string>, max: number) => {
  const kept: Array<string> = [];
  let used = 0;
  for (const line of lines) {
    if (used + line.length + 1 > max) break;
    kept.push(line);
    used += line.length + 1;
  }
  return kept.join("\n");
};

/**
 * The text a diff comment keeps: lines `start` to `end` of one side and up to three lines on each
 * side of them, taken only from consecutive lines the side shows. Null when a selected line is
 * not shown.
 */
export function diffCommentText(
  lines: ReadonlyArray<DiffSideLine>,
  start: number,
  end: number,
): Pick<DiffCommentAnchor, "lines" | "before" | "after"> | null {
  const byNumber = new Map(lines.map((line) => [line.number, line.text]));
  const selected: Array<string> = [];
  for (let number = start; number <= end; number++) {
    const text = byNumber.get(number);
    if (text === undefined) return null;
    selected.push(text);
  }
  const before: Array<string> = [];
  for (let number = start - 1; number >= start - DIFF_COMMENT_CONTEXT_LINES; number--) {
    const text = byNumber.get(number);
    if (text === undefined) break;
    before.unshift(text);
  }
  const after: Array<string> = [];
  for (let number = end + 1; number <= end + DIFF_COMMENT_CONTEXT_LINES; number++) {
    const text = byNumber.get(number);
    if (text === undefined) break;
    after.push(text);
  }
  const joined = selected.join("\n");
  return {
    lines:
      joined.length <= DIFF_COMMENT_LINES_MAX_LENGTH
        ? joined
        : joined.slice(0, DIFF_COMMENT_LINES_MAX_LENGTH),
    before: clipFromEnd(before, DIFF_COMMENT_CONTEXT_MAX_LENGTH),
    after: clipFromStart(after, DIFF_COMMENT_CONTEXT_MAX_LENGTH),
  };
}

/** Every line of a file as one side of a diff, for text read whole from disk or git. */
export function fileSideLines(contents: string): ReadonlyArray<DiffSideLine> {
  const lines = contents.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines.map((text, index) => ({ number: index + 1, text }));
}

/** Whether a file with these paths is the one a comment was made on, following a rename. */
export function isDiffCommentFile(
  anchor: Pick<DiffCommentAnchor, "path">,
  file: { readonly path: string; readonly previousPath?: string | null | undefined },
): boolean {
  return file.path === anchor.path || file.previousPath === anchor.path;
}

/**
 * Places a diff comment on the lines one side of a newer revision shows. Keeps its lines when
 * their text is unchanged there; otherwise finds the selected block, preferring the match nearest
 * the old position and then the one whose surrounding context matches best; otherwise reports it
 * outdated. A comment whose selected text was cut short to fit cannot be matched and is outdated
 * once its lines change.
 */
export function resolveDiffCommentAnchor(
  anchor: Pick<DiffCommentAnchor, "start" | "end" | "lines" | "before" | "after">,
  lines: ReadonlyArray<DiffSideLine>,
): DiffCommentPlacement {
  const selected = splitLines(anchor.lines);
  if (selected.length === 0) return { status: "outdated" };
  const byNumber = new Map(lines.map((line) => [line.number, line.text]));
  const matchesAt = (start: number) =>
    selected.every((text, offset) => sameLine(byNumber.get(start + offset), text));
  const span = selected.length - 1;
  if (matchesAt(anchor.start)) return { status: "placed", start: anchor.start, end: anchor.start + span };

  const before = splitLines(anchor.before);
  const after = splitLines(anchor.after);
  const contextScore = (start: number) => {
    let score = 0;
    for (let offset = 1; offset <= before.length; offset++)
      if (sameLine(byNumber.get(start - offset), before[before.length - offset]!)) score++;
    for (let offset = 0; offset < after.length; offset++)
      if (sameLine(byNumber.get(start + selected.length + offset), after[offset]!)) score++;
    return score;
  };
  let best: { start: number; distance: number; score: number } | null = null;
  for (const line of lines) {
    if (!sameLine(line.text, selected[0]!) || !matchesAt(line.number)) continue;
    const candidate = {
      start: line.number,
      distance: Math.abs(line.number - anchor.start),
      score: contextScore(line.number),
    };
    if (
      best === null ||
      candidate.distance < best.distance ||
      (candidate.distance === best.distance && candidate.score > best.score)
    )
      best = candidate;
  }
  return best === null
    ? { status: "outdated" }
    : { status: "placed", start: best.start, end: best.start + span };
}
