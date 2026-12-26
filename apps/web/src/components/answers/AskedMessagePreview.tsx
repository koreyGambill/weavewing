import type { OrchestrationMessageContext, ScopedThreadRef } from "@weave/contracts";
import { CHAT_USER_MARKDOWN_REMARK_PLUGINS } from "@weave/shared/markdownPipeline";

import { asKnownContextRecord, resolveUserMessageContext } from "~/lib/composerContextRecords";
import { isFileAttachment, isImageAttachment, type ChatAttachment } from "../../types";
import ChatMarkdown from "../ChatMarkdown";
import { UserMessageContextReferenceChip } from "../chat/UserMessageContextChips";

export interface AskedMessage {
  readonly text: string;
  readonly context?: OrchestrationMessageContext | undefined;
}

/** The message a tracked answer was asked in, with its quotes, comments and chips as sent. */
export function AskedMessagePreview({
  message,
  threadRef,
  cwd,
  attachments = [],
  onOpenAttachment = () => {},
}: {
  /** The message's own, which its image and file references show. */
  readonly attachments?: ReadonlyArray<ChatAttachment>;
  readonly onOpenAttachment?: () => void;
  readonly message: AskedMessage;
  readonly threadRef: ScopedThreadRef;
  readonly cwd?: string | undefined;
}) {
  const resolved = resolveUserMessageContext(message);
  return (
    <div className="text-sm">
      <ChatMarkdown
        text={resolved.text}
        cwd={cwd}
        threadRef={threadRef}
        lineBreaks
        parseRawHtml={false}
        extraRemarkPlugins={CHAT_USER_MARKDOWN_REMARK_PLUGINS}
        renderContextReference={(reference) => {
          const record = asKnownContextRecord(resolved.recordsById.get(reference.contextId));
          const attachment =
            record?.kind === "image" || record?.kind === "file"
              ? attachments.find(({ id }) => id === record.attachmentId)
              : undefined;
          return (
            <UserMessageContextReferenceChip
              reference={reference}
              record={record}
              annotationImage={null}
              attachment={
                attachment && (isImageAttachment(attachment) || isFileAttachment(attachment))
                  ? attachment
                  : null
              }
              onExpandImage={onOpenAttachment}
              onExpandVideo={onOpenAttachment}
              onOpenFile={onOpenAttachment}
            />
          );
        }}
      />
    </div>
  );
}
