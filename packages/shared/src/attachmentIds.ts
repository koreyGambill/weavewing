import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils";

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

const THREAD_HASH_CHARS = 16;

/** The file-name-safe thread id before any length limit or pending-upload reservation. */
export const normalizeThreadAttachmentId = (threadId: string) =>
  threadId
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/gi, "-")
    .replace(/-+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "");

const cut = (segment: string, length: number) => segment.slice(0, length).replace(/[-_]+$/g, "");

/** The thread's id made safe for a file name and cut. Delegated threads of one parent can share it. */
export function toSafeThreadAttachmentSegment(threadId: string): string | null {
  const segment = cut(
    normalizeThreadAttachmentId(threadId),
    ATTACHMENT_ID_THREAD_SEGMENT_MAX_CHARS,
  );
  if (segment.length === 0) {
    return null;
  }
  return segment === PENDING_ATTACHMENT_THREAD_SEGMENT ? "_pending" : segment;
}

/** The segment new attachment ids carry. One that would be cut ends in a hash of the full thread id. */
export function ownThreadAttachmentSegment(threadId: string): string | null {
  const safe = normalizeThreadAttachmentId(threadId);
  if (safe.length <= ATTACHMENT_ID_THREAD_SEGMENT_MAX_CHARS)
    return toSafeThreadAttachmentSegment(threadId);
  const hash = bytesToHex(sha256(utf8ToBytes(threadId))).slice(0, THREAD_HASH_CHARS);
  return `${cut(safe, ATTACHMENT_ID_THREAD_SEGMENT_MAX_CHARS - THREAD_HASH_CHARS - 1)}-${hash}`;
}

/** The owning thread's segment of a canonical attachment id, or null when it is not one. */
export function threadSegmentOfAttachmentId(attachmentId: string): string | null {
  return attachmentId.match(ATTACHMENT_ID_PATTERN)?.[1]?.toLowerCase() ?? null;
}

/**
 * Every segment that marks an attachment id as the thread's. Older ids of a long thread id carry
 * only its cut segment, which delegated siblings share.
 */
export const attachmentOwnerSegments = (threadId: string): ReadonlyArray<string | null> => [
  ownThreadAttachmentSegment(threadId),
  toSafeThreadAttachmentSegment(threadId),
];

/**
 * Whether the thread owns the attachment. An older id that delegated siblings share belongs to
 * every one of them.
 */
export function attachmentBelongsToThread(attachmentId: string, threadId: string): boolean {
  const segment = threadSegmentOfAttachmentId(attachmentId);
  return segment !== null && attachmentOwnerSegments(threadId).includes(segment);
}
