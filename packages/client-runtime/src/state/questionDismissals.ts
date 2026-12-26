import type { WaitingItemSummary } from "@weave/contracts";

/** A question the user dismissed, as a row of the thread's conversation. */
export interface QuestionDismissal {
  readonly id: string;
  readonly kind: "question-dismissed";
  readonly createdAt: string;
  readonly runId: null;
  readonly questionId: string;
  readonly questionRef: string;
  readonly title: string;
}

/** The user's dismissals among a thread's mirrored questions, oldest first. */
export function questionDismissals(
  waiting: ReadonlyArray<WaitingItemSummary> | undefined,
): ReadonlyArray<QuestionDismissal> {
  return (waiting ?? [])
    .flatMap((item) =>
      item.kind === "question" && item.state === "dismissed" && item.userChangedAt !== undefined
        ? [
            {
              id: `question-dismissed:${item.key}`,
              kind: "question-dismissed" as const,
              createdAt: item.userChangedAt,
              runId: null,
              questionId: item.key,
              questionRef: item.ref,
              title: item.title,
            },
          ]
        : [],
    )
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/**
 * `entries` with each dismissal, oldest first, after the last entry that is not newer than it.
 * While older history is still to load, one older than every loaded entry waits for it, so it
 * never lands at the top out of order.
 */
export function withQuestionDismissals<Entry extends { readonly createdAt: string }>(
  entries: ReadonlyArray<Entry>,
  dismissals: ReadonlyArray<Entry>,
  historyComplete: boolean,
): ReadonlyArray<Entry> {
  const first = entries[0];
  const placed = dismissals.filter(
    (dismissal) => historyComplete || first === undefined || dismissal.createdAt >= first.createdAt,
  );
  if (placed.length === 0) return entries;
  const merged = [...entries];
  for (const dismissal of placed) {
    const before = merged.findLastIndex((entry) => entry.createdAt <= dismissal.createdAt);
    merged.splice(before + 1, 0, dismissal);
  }
  return merged;
}
