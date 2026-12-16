import { THREAD_BRIEF_GUIDANCE } from "@weave/contracts";

export { THREAD_BRIEF_TEMPLATE_PROMPT } from "@weave/contracts";

/** What the Brief tab's Refresh puts in the composer. */
export const THREAD_BRIEF_REFRESH_REQUEST = `Refresh the historical thread brief using the latest conversation and evidence. Read the current revision with thread_brief_read, then save with thread_brief_write. ${THREAD_BRIEF_GUIDANCE}`;
