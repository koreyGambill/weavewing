import type { ThreadRecordEntry } from "@weave/contracts";

export interface RecordPage {
  readonly entries: ReadonlyArray<ThreadRecordEntry>;
  readonly next: number | null;
}

/**
 * The proposals across the loaded pages of a thread's record, in record order and each once, and
 * the cursor of the page after the last, or null when there is none or a page has not loaded.
 * Pages keep the cursors they were loaded with, so after a proposal is resolved a refreshed page
 * can repeat the first entries of the next one, but never skip any.
 */
export function mergeRecordPages(pages: ReadonlyArray<RecordPage | null>): {
  readonly proposals: ReadonlyArray<ThreadRecordEntry>;
  readonly next: number | null;
} {
  const seen = new Set<string>();
  const proposals: ThreadRecordEntry[] = [];
  for (const page of pages) {
    for (const entry of page?.entries ?? []) {
      if (entry.state !== "proposed" || seen.has(entry.id)) continue;
      seen.add(entry.id);
      proposals.push(entry);
    }
  }
  const last = pages.at(-1);
  return { proposals, next: pages.includes(null) || !last ? null : last.next };
}
