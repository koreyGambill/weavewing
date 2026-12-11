import type { OrchestrationMessageContext, ScopedThreadRef } from "@weave/contracts";
import { CHAT_USER_MARKDOWN_REMARK_PLUGINS } from "@weave/shared/markdownPipeline";

import { asKnownContextRecord, resolveUserMessageContext } from "~/lib/composerContextRecords";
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
}: {
  readonly message: AskedMessage;
  readonly threadRef: ScopedThreadRef;
  readonly cwd?: string | undefined;
}) {
  const resolved = resolveUserMessageContext(message);
  return (
    <div className="max-h-80 overflow-y-auto text-sm">
      <ChatMarkdown
        text={resolved.text}
        cwd={cwd}
        threadRef={threadRef}
        lineBreaks
        parseRawHtml={false}
        extraRemarkPlugins={CHAT_USER_MARKDOWN_REMARK_PLUGINS}
        renderContextReference={(reference) => (
          <UserMessageContextReferenceChip
            reference={reference}
            record={asKnownContextRecord(resolved.recordsById.get(reference.contextId))}
            annotationImage={null}
            attachment={null}
            onExpandImage={() => {}}
            onExpandVideo={() => {}}
            onOpenFile={() => {}}
          />
        )}
      />
    </div>
  );
}
