// Attachment ids are `<thread segment>-<uuid>[-<extension>]`, so an id names the thread that owns it.
export const ATTACHMENT_ID_THREAD_SEGMENT_MAX_CHARS = 80;
export const PENDING_ATTACHMENT_THREAD_SEGMENT = "pending";

export const ATTACHMENT_ID_FILE_EXTENSION_PATTERN = "[a-z0-9]{1,10}";
const ATTACHMENT_ID_THREAD_SEGMENT_PATTERN = "[a-z0-9_]+(?:-[a-z0-9_]+)*";
const ATTACHMENT_ID_UUID_PATTERN = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
/** Groups: thread segment, uuid, and the optional file extension. */
export const ATTACHMENT_ID_PATTERN = new RegExp(
  `^(${ATTACHMENT_ID_THREAD_SEGMENT_PATTERN})-(${ATTACHMENT_ID_UUID_PATTERN})(?:-(${ATTACHMENT_ID_FILE_EXTENSION_PATTERN}))?$`,
  "i",
);

export function toSafeThreadAttachmentSegment(threadId: string): string | null {
  const segment = threadId
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/gi, "-")
    .replace(/-+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "")
    .slice(0, ATTACHMENT_ID_THREAD_SEGMENT_MAX_CHARS)
    .replace(/[-_]+$/g, "");
  if (segment.length === 0) {
    return null;
  }
  return segment === PENDING_ATTACHMENT_THREAD_SEGMENT ? "_pending" : segment;
}

/** The owning thread's segment of a canonical attachment id, or null when it is not one. */
export function threadSegmentOfAttachmentId(attachmentId: string): string | null {
  return attachmentId.match(ATTACHMENT_ID_PATTERN)?.[1]?.toLowerCase() ?? null;
}

/** Whether a page answer's page is one of this thread's attachments, the only place it may go. */
export function pageAnswerBelongsToThread(pageAttachmentId: string, threadId: string): boolean {
  const segment = toSafeThreadAttachmentSegment(threadId);
  return segment !== null && threadSegmentOfAttachmentId(pageAttachmentId) === segment;
}
