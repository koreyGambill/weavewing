import type { WaitingItemContextRecord } from "@weave/contracts";
import { MessageCircleIcon } from "lucide-react";

import { ContextChipShell } from "../contextChipParts";

/** A Discuss reference: which waiting item the message is about, with its title on hover. */
export function WaitingItemChip({
  record,
  copyMarkdown,
}: {
  readonly record: WaitingItemContextRecord;
  readonly copyMarkdown?: string | undefined;
}) {
  return (
    <ContextChipShell
      kind="neutral"
      icon={<MessageCircleIcon />}
      label={record.label}
      data-markdown-copy={copyMarkdown}
      tooltip={`${record.ref}: ${record.title}`}
    />
  );
}
