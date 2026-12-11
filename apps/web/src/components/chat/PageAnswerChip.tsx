import { scopedThreadKey } from "@weave/client-runtime/environment";
import {
  COMPOSER_CONTEXT_PAGE_ANSWER_TEXT_MAX_CHARS,
  type PageAnswerContextRecord,
  type ScopedThreadRef,
} from "@weave/contracts";
import { AppWindowIcon } from "lucide-react";

import { textDirection } from "~/textDirection";
import { ContextChipPopover } from "../contextChipParts";
import { revealPageInChat } from "../questions/questionReveal";
import { pageAnswerChipLabel, pageAnswerExcerpt } from "./pageAnswerLabel";

/**
 * Text a rendered page handed to the composer; the popover shows all of it, and with
 * `onTextChange` lets the user edit what will be sent.
 */
export function PageAnswerChip(props: {
  readonly record: PageAnswerContextRecord;
  /** The thread whose chat shows the page, for Go to. */
  readonly threadRef?: ScopedThreadRef | undefined;
  readonly copyMarkdown?: string | undefined;
  readonly onTextChange?: ((text: string) => void) | undefined;
}) {
  const { record, onTextChange, threadRef } = props;
  const excerpt = pageAnswerExcerpt(record.text);
  return (
    <ContextChipPopover
      kind="neutral"
      icon={<AppWindowIcon />}
      label={pageAnswerChipLabel(record)}
      accessibleLabel={`Page answer from ${record.title}: ${excerpt}`}
      copyMarkdown={props.copyMarkdown}
      composerLayer={onTextChange !== undefined}
      goTo={
        threadRef
          ? [
              {
                label: "Go to page",
                onSelect: () =>
                  revealPageInChat(
                    scopedThreadKey(threadRef),
                    record.pageAttachmentId,
                    record.title,
                  ),
              },
            ]
          : undefined
      }
    >
      {onTextChange ? (
        <textarea
          aria-label={`Edit the answer from ${record.title}`}
          maxLength={COMPOSER_CONTEXT_PAGE_ANSWER_TEXT_MAX_CHARS}
          rows={3}
          dir={textDirection(record.text)}
          className="field-sizing-content block max-h-80 min-h-16 w-full resize-none bg-transparent px-1 py-1.5 text-base outline-none sm:text-sm"
          value={record.text}
          onChange={(event) => onTextChange(event.currentTarget.value)}
        />
      ) : (
        <p className="max-h-80 overflow-y-auto whitespace-pre-wrap break-words text-sm">
          {record.text}
        </p>
      )}
    </ContextChipPopover>
  );
}
