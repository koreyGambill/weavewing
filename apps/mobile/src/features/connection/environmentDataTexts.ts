import {
  COUNTS_GREW_TEXT,
  type ServerDataCounts,
  unsentDataText,
} from "@weave/client-runtime/connection";

const threadCount = (threads: number) => `${threads} ${threads === 1 ? "thread" : "threads"}`;

export function removeEnvironmentText(
  label: string,
  { threads, unsent }: ServerDataCounts,
  grew = false,
): string {
  const lost = unsentDataText(unsent);
  return `${grew ? `${COUNTS_GREW_TEXT} ` : ""}${
    lost === null ? "" : `This permanently deletes ${lost} for ${label}. `
  }This device forgets its pairing, credentials${
    threads === 0 ? "" : `, saved copies of ${threadCount(threads)}`
  } and saved settings. The threads on ${label} stay. Switch it off instead to keep everything here.`;
}

export function deleteSavedDataText({ threads, unsent }: ServerDataCounts, grew = false): string {
  const kept = unsentDataText(unsent);
  const one = unsent !== null && unsent.drafts + unsent.queued + unsent.reviews === 1;
  return `${grew ? `${COUNTS_GREW_TEXT} ` : ""}This deletes ${
    threads === 0 ? "" : `the saved list of ${threadCount(threads)}, saved messages and `
  }a copy of the server’s settings. Nothing is deleted on the server. It stays listed here, so you can pair again.${
    kept === null
      ? ""
      : unsent === null
        ? "\n\nAny unsent drafts, queued messages and reviews stay unless you delete them too."
        : `\n\nYour ${kept} ${one ? "stays" : "stay"} unless you delete ${one ? "it" : "them"} too.`
  }`;
}
