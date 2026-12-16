import type { ThreadRecordEntry } from "@weave/contracts";

export interface RecordPage {
  readonly entries: ReadonlyArray<ThreadRecordEntry>;
  readonly next: number | null;
}

/**
 * The entries in force and the proposals across the loaded pages of a thread's record, each in
 * record order and once, and the cursor of the page after the last, or null when there is none or
 * a page has not loaded. Pages keep the cursors they were loaded with, so after an entry is
 * resolved a refreshed page can repeat the first entries of the next one, but never skip any.
 */
export function mergeRecordPages(pages: ReadonlyArray<RecordPage | null>): {
  readonly active: ReadonlyArray<ThreadRecordEntry>;
  readonly proposals: ReadonlyArray<ThreadRecordEntry>;
  readonly next: number | null;
} {
  const seen = new Set<string>();
  const active: ThreadRecordEntry[] = [];
  const proposals: ThreadRecordEntry[] = [];
  for (const page of pages) {
    for (const entry of page?.entries ?? []) {
      if (seen.has(entry.id)) continue;
      if (entry.state === "proposed") proposals.push(entry);
      else if (entry.state === "active") active.push(entry);
      else continue;
      seen.add(entry.id);
    }
  }
  const last = pages.at(-1);
  return { active, proposals, next: pages.includes(null) || !last ? null : last.next };
}
