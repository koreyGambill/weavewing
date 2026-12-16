import { THREAD_BRIEF_GUIDANCE } from "@weave/contracts";

export const THREAD_BRIEF_TEMPLATE_PROMPT = `Context crossed 80%. Refresh the historical thread brief before compaction. Use thread_brief_read, then save with thread_brief_write using the saved brief revision as expectedRevision (0 if absent). ${THREAD_BRIEF_GUIDANCE} If the revision changed, read again and reconcile the edits before saving.`;

/** What the Brief tab's Refresh puts in the composer. */
export const THREAD_BRIEF_REFRESH_REQUEST = `Refresh the historical thread brief using the latest conversation and evidence. Read the current revision with thread_brief_read, then save with thread_brief_write. ${THREAD_BRIEF_GUIDANCE}`;
