import {
  questionDismissals,
  withQuestionDismissals,
} from "@weave/client-runtime/state/question-dismissals";
import type { WaitingItemSummary } from "@weave/contracts";

import type { ThreadFeedEntry } from "../../../lib/threadActivity";

export type QuestionDismissedEntry = Extract<ThreadFeedEntry, { type: "question-dismissed" }>;

export function questionDismissalRows(
  waiting: ReadonlyArray<WaitingItemSummary> | undefined,
): ReadonlyArray<QuestionDismissedEntry> {
  return questionDismissals(waiting).map((dismissal) => ({
    ...dismissal,
    type: "question-dismissed",
  }));
}

/**
 * Places dismissals among the presented rows. They stay out of the feed that is grouped and
 * folded, where one after running work would make that work read as finished. The live
 * "Thinking" row, dated from the start of the turn, stays last.
 */
export function placeQuestionDismissals(
  rows: ReadonlyArray<ThreadFeedEntry>,
  dismissals: ReadonlyArray<QuestionDismissedEntry>,
  historyComplete: boolean,
): ReadonlyArray<ThreadFeedEntry> {
  const last = rows.at(-1);
  if (last?.type !== "thinking") return withQuestionDismissals(rows, dismissals, historyComplete);
  return [...withQuestionDismissals(rows.slice(0, -1), dismissals, historyComplete), last];
}
