/** Keep edit keys separate to preserve original drafts. */
const QUEUED_EDIT_DRAFT_MARKER = "~queued-edit~";

export function queuedEditDraftKey(threadKey: string, runId: string): string {
  return `${threadKey}${QUEUED_EDIT_DRAFT_MARKER}${runId}`;
}

export function isQueuedEditDraftKey(draftKey: string): boolean {
  return draftKey.includes(QUEUED_EDIT_DRAFT_MARKER);
}

/** An interrupted edit waits under its own key, beside the thread's draft, until it is taken back. */
const SET_ASIDE_EDIT_MARKER = "~set-aside-edit~";

/** Keys of one thread sort by the time their edits were interrupted. */
export function setAsideEditKey(queuedEditKey: string, at: string): string {
  const [threadKey, runId] = queuedEditKey.split(QUEUED_EDIT_DRAFT_MARKER);
  return `${threadKey}${SET_ASIDE_EDIT_MARKER}${at}~${runId}`;
}

export function isSetAsideEditKey(draftKey: string, threadKey: string): boolean {
  return draftKey.startsWith(`${threadKey}${SET_ASIDE_EDIT_MARKER}`);
}
