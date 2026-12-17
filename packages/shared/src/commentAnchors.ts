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

// Only a carriage return ending the line is ignored; trailing spaces can be part of a string.
const withoutCarriageReturn = (line: string) => line.replace(/\r$/, "");
const sameLine = (left: string | undefined, right: string) =>
  left !== undefined && withoutCarriageReturn(left) === withoutCarriageReturn(right);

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
): Pick<DiffCommentAnchor, "lines" | "before" | "after" | "clipped"> | null {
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
  const clipped = joined.length > DIFF_COMMENT_LINES_MAX_LENGTH;
  return {
    lines: clipped ? joined.slice(0, DIFF_COMMENT_LINES_MAX_LENGTH) : joined,
    clipped,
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
 * Places a diff comment on a revision: on the copy of its lines whose context matches best, with
 * the saved line only breaking ties, so a duplicate at the saved line cannot take a comment whose
 * block moved. A tie on both is outdated rather than a guess. A selection stored clipped matches
 * on the part it kept; any other matches only in full, whatever its length.
 */
export function resolveDiffCommentAnchor(
  anchor: Pick<DiffCommentAnchor, "start" | "end" | "lines" | "before" | "after" | "clipped">,
  lines: ReadonlyArray<DiffSideLine>,
): DiffCommentPlacement {
  const count = anchor.end - anchor.start + 1;
  const kept = anchor.lines.split("\n");
  const clipped = anchor.clipped === true;
  if (clipped ? kept.length > count : kept.length !== count) return { status: "outdated" };
  const byNumber = new Map(lines.map((line) => [line.number, line.text]));
  const matchesAt = (start: number) => {
    for (let offset = 0; offset < count; offset++) {
      const text = byNumber.get(start + offset);
      if (text === undefined) return false;
      if (offset >= kept.length) continue;
      const want = kept[offset]!;
      const last = offset === kept.length - 1;
      if (clipped && last ? !text.startsWith(want) : !sameLine(text, want)) return false;
    }
    return true;
  };
  const span = count - 1;

  const before = splitLines(anchor.before);
  const after = splitLines(anchor.after);
  const contextScore = (start: number) => {
    let score = 0;
    for (let offset = 1; offset <= before.length; offset++)
      if (sameLine(byNumber.get(start - offset), before[before.length - offset]!)) score++;
    for (let offset = 0; offset < after.length; offset++)
      if (sameLine(byNumber.get(start + count + offset), after[offset]!)) score++;
    return score;
  };
  const candidates = lines
    .filter((line) => matchesAt(line.number))
    .map((line) => ({
      start: line.number,
      distance: Math.abs(line.number - anchor.start),
      score: contextScore(line.number),
    }))
    .sort((left, right) => right.score - left.score || left.distance - right.distance);
  const [best, second] = candidates;
  if (best === undefined) return { status: "outdated" };
  if (second !== undefined && second.score === best.score && second.distance === best.distance)
    return { status: "outdated" };
  return { status: "placed", start: best.start, end: best.start + span };
}
