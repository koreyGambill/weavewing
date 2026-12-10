import type { PageAnswerContextRecord } from "@weave/contracts";
import { AppWindowIcon } from "lucide-react";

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

/** Text a rendered page handed to the composer; the popover shows all of it. */
export function PageAnswerChip(props: {
  readonly record: PageAnswerContextRecord;
  readonly copyMarkdown?: string | undefined;
}) {
  const excerpt = pageAnswerExcerpt(props.record.text);
  return (
    <ContextChipPopover
      kind="neutral"
      icon={<AppWindowIcon />}
      label={`“${excerpt}” · ${props.record.title}`}
      accessibleLabel={`Page answer from ${props.record.title}: ${excerpt}`}
      copyMarkdown={props.copyMarkdown}
    >
      <p className="max-h-80 overflow-y-auto whitespace-pre-wrap break-words text-sm">
        {props.record.text}
      </p>
    </ContextChipPopover>
  );
}
