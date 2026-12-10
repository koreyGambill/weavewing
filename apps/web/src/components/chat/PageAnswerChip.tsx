import {
  COMPOSER_CONTEXT_PAGE_ANSWER_TEXT_MAX_CHARS,
  type PageAnswerContextRecord,
} from "@weave/contracts";
import { AppWindowIcon } from "lucide-react";

import { textDirection } from "~/textDirection";
import { ContextChipPopover } from "../contextChipParts";

const EXCERPT_GRAPHEMES = 40;
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** The answer's opening words on one line, so the chip shows what a page button staged. */
function pageAnswerExcerpt(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  const parts = Array.from(graphemes.segment(line), (part) => part.segment);
  return parts.length > EXCERPT_GRAPHEMES
    ? `${parts.slice(0, EXCERPT_GRAPHEMES).join("").trimEnd()}…`
    : line;
}

/**
 * Text a rendered page handed to the composer; the popover shows all of it, and with
 * `onTextChange` lets the user edit what will be sent.
 */
export function PageAnswerChip(props: {
  readonly record: PageAnswerContextRecord;
  readonly copyMarkdown?: string | undefined;
  readonly onTextChange?: ((text: string) => void) | undefined;
}) {
  const { record, onTextChange } = props;
  const excerpt = pageAnswerExcerpt(record.text);
  return (
    <ContextChipPopover
      kind="neutral"
      icon={<AppWindowIcon />}
      label={`“${excerpt}” · ${record.title}`}
      accessibleLabel={`Page answer from ${record.title}: ${excerpt}`}
      copyMarkdown={props.copyMarkdown}
      composerLayer={onTextChange !== undefined}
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
