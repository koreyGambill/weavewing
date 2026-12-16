import type {
  PullRequestReviewGuide,
  PullRequestReviewGuideNote,
  PullRequestReviewGuideRevision,
} from "@weave/contracts";

/** Notes or questions one rebuild may add to one stop. */
export const GUIDE_EDIT_ADDITIONS_MAX = 5;
/** A stop keeps at most this many notes and this many questions, the newest. */
export const GUIDE_STOP_NOTES_MAX = 30;
export const GUIDE_STOP_QUESTIONS_MAX = 20;
/** The guide keeps its newest revisions. */
export const GUIDE_REVISIONS_MAX = 20;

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
      notes.push(...(edit.notes ?? []).slice(0, GUIDE_EDIT_ADDITIONS_MAX));
      for (const question of (edit.questions ?? []).slice(0, GUIDE_EDIT_ADDITIONS_MAX)) {
        const text = question.trim();
        if (text !== "" && !questions.includes(text)) questions.push(text);
      }
    }
    return {
      ...stop,
      summary,
      // Past the cap the oldest go, since a rebuild's additions correct what came before.
      notes: notes.slice(-GUIDE_STOP_NOTES_MAX),
      questions: questions.slice(-GUIDE_STOP_QUESTIONS_MAX),
    };
  });
  return {
    ...guide,
    stops,
    revisions: [...(guide.revisions ?? []), revision].slice(-GUIDE_REVISIONS_MAX),
  };
}
