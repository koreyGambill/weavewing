export interface UnsentCounts {
  readonly drafts: number;
  readonly queued: number;
}

const counted = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;

/** "2 unsent drafts and 1 queued message", or null when nothing is unsent. */
function unsentText({ drafts, queued }: UnsentCounts): string | null {
  const parts = [
    ...(drafts === 0 ? [] : [counted(drafts, "unsent draft")]),
    ...(queued === 0 ? [] : [counted(queued, "queued message")]),
  ];
  return parts.length === 0 ? null : parts.join(" and ");
}

/** `unsent` is null when this device could not count it. */
export function removeEnvironmentText(label: string, unsent: UnsentCounts | null): string {
  const lost = unsent === null ? "any unsent drafts and queued messages" : unsentText(unsent);
  return `${
    lost === null ? "" : `This permanently deletes ${lost} for ${label}. `
  }This device forgets its pairing, credentials and saved copies of its threads. The threads on ${label} stay. Switch it off instead to keep everything here.`;
}

/** `unsent` is null when this device could not count it. */
export function deleteSavedDataText(threads: number, unsent: UnsentCounts | null): string {
  const kept = unsent === null ? "unsent drafts and queued messages" : unsentText(unsent);
  const one = unsent !== null && unsent.drafts + unsent.queued === 1;
  return `This deletes the saved list of ${counted(threads, "thread")}, saved messages and a copy of the server’s settings. Nothing is deleted on the server. It stays listed here, so you can pair again.${
    kept === null
      ? ""
      : `\n\nYour ${kept} ${one ? "stays" : "stay"} unless you delete ${one ? "it" : "them"} too.`
  }`;
}
