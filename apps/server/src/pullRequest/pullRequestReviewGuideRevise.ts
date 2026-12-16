import type {
  PullRequestReviewGuide,
  PullRequestReviewGuideNote,
  PullRequestReviewGuideRevision,
} from "@weave/contracts";

/** One change a comment rebuild makes to a guide stop, named by its index. */
export interface ReviewGuideStopEdit {
  readonly stop: number;
  readonly summary?: string | undefined;
  readonly notes?: ReadonlyArray<PullRequestReviewGuideNote> | undefined;
  readonly questions?: ReadonlyArray<string> | undefined;
}

/**
 * Applies stop edits to a guide and records the revision, or names the stop indexes that do not
 * exist so nothing is applied.
 */
export function reviseReviewGuide(
  guide: PullRequestReviewGuide,
  edits: ReadonlyArray<ReviewGuideStopEdit>,
  revision: PullRequestReviewGuideRevision,
): PullRequestReviewGuide | { readonly missingStops: ReadonlyArray<number> } {
  const missingStops = edits
    .map((edit) => edit.stop)
    .filter((stop) => !Number.isInteger(stop) || stop < 0 || stop >= guide.stops.length);
  if (missingStops.length > 0) return { missingStops };
  const stops = guide.stops.map((stop, index) => {
    let summary = stop.summary;
    const notes = [...stop.notes];
    const questions = [...stop.questions];
    for (const edit of edits) {
      if (edit.stop !== index) continue;
      const replacement = edit.summary?.trim() ?? "";
      if (replacement !== "") summary = replacement;
      notes.push(...(edit.notes ?? []));
      for (const question of edit.questions ?? []) {
        const text = question.trim();
        if (text !== "" && !questions.includes(text)) questions.push(text);
      }
    }
    return { ...stop, summary, notes, questions };
  });
  return { ...guide, stops, revisions: [...(guide.revisions ?? []), revision] };
}
