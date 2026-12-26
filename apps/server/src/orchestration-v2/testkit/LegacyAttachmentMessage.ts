import {
  ChatAttachmentId,
  ComposerContextId,
  type ChatAttachment,
  type OrchestrationMessageContext,
  type ThreadId,
} from "@weave/contracts";
import { toSafeThreadAttachmentSegment } from "@weave/shared/attachmentIds";

export function legacyAttachmentMessage(threadId: ThreadId) {
  const attachment: ChatAttachment = {
    type: "file",
    id: ChatAttachmentId.make(
      `${toSafeThreadAttachmentSegment(threadId)}-00000000-0000-4000-8000-000000000001-txt`,
    ),
    name: "notes.txt",
    mimeType: "text/plain",
    sizeBytes: 4,
  };
  const context: OrchestrationMessageContext = {
    version: 1,
    records: [
      {
        version: 1,
        kind: "file",
        contextId: ComposerContextId.make("notes"),
        label: attachment.name,
        attachmentId: attachment.id,
        name: attachment.name,
        mimeType: attachment.mimeType,
        sizeBytes: attachment.sizeBytes,
      },
    ],
  };
  return { attachment, context, reference: "[notes](t3-context://v1/file/notes)" };
}
