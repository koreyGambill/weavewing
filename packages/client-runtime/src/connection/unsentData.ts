/** How much of a server this device keeps, for the dialogs that delete it. */
export interface ServerDataCounts {
  readonly threads: number;
  /** Null when this device could not read what was not sent. */
  readonly unsent: {
    readonly drafts: number;
    readonly queued: number;
    /** Pull requests with review comments that were not sent. */
    readonly reviews: number;
  } | null;
}

const counted = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;

/** "2 unsent drafts, 1 queued message and 1 unsent review", or null when everything was sent. */
export function unsentDataText(unsent: ServerDataCounts["unsent"]): string | null {
  if (unsent === null) return "any unsent drafts, queued messages and reviews";
  const parts = [
    ...(unsent.drafts === 0 ? [] : [counted(unsent.drafts, "unsent draft")]),
    ...(unsent.queued === 0 ? [] : [counted(unsent.queued, "queued message")]),
    ...(unsent.reviews === 0 ? [] : [counted(unsent.reviews, "unsent review")]),
  ];
  const last = parts.pop();
  if (last === undefined) return null;
  return parts.length === 0 ? last : `${parts.join(", ")} and ${last}`;
}

export function serverDataGrew(before: ServerDataCounts, now: ServerDataCounts): boolean {
  if (now.threads > before.threads) return true;
  if (now.unsent === null) return before.unsent !== null;
  return (
    before.unsent !== null &&
    (now.unsent.drafts > before.unsent.drafts ||
      now.unsent.queued > before.unsent.queued ||
      now.unsent.reviews > before.unsent.reviews)
  );
}

/**
 * Asks with the current counts and returns the answer, or null when the user declines. Asks again
 * with the new counts when they went up while the user was deciding.
 */
export async function confirmWithCurrentCounts<A>(
  read: () => Promise<ServerDataCounts>,
  ask: (counts: ServerDataCounts, grew: boolean) => Promise<A | null>,
): Promise<A | null> {
  let counts = await read();
  let grew = false;
  for (;;) {
    const answer = await ask(counts, grew);
    if (answer === null) return null;
    const now = await read();
    if (!serverDataGrew(counts, now)) return answer;
    counts = now;
    grew = true;
  }
}

export const COUNTS_GREW_TEXT = "More was saved while this was open. These are the new numbers.";

/** "Still on this device: saved threads and unsent drafts." */
export function undeletedText(left: ReadonlyArray<string>): string {
  return `Still on this device: ${new Intl.ListFormat("en").format(left)}.`;
}
