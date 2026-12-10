import type { PageAnswerContextRecord } from "@weave/contracts";
import { AppWindowIcon } from "lucide-react";

import { ContextChipPopover } from "../contextChipParts";

/** Text a rendered page handed to the composer; the popover shows all of it. */
export function PageAnswerChip(props: {
  readonly record: PageAnswerContextRecord;
  readonly copyMarkdown?: string | undefined;
}) {
  return (
    <ContextChipPopover
      kind="neutral"
      icon={<AppWindowIcon />}
      label={`Page answer · ${props.record.title}`}
      accessibleLabel={`Page answer, ${props.record.title}`}
      copyMarkdown={props.copyMarkdown}
    >
      <p className="max-h-80 overflow-y-auto whitespace-pre-wrap break-words text-sm">
        {props.record.text}
      </p>
    </ContextChipPopover>
  );
}
