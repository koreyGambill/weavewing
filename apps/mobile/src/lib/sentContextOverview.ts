import type { ComposerContextRecord, OrchestrationMessageContext } from "@t3tools/contracts";
import {
  sentContextBlocks,
  sentMessageContext,
  type SentContextBlock,
} from "@t3tools/shared/sentContext";

/**
 * What a sent user message's references carried, in first-reference order, with the records the
 * entries open from. Messages sent before structured context are upgraded from their text, so
 * their records come from the upgrade, not `message.context`. No entries means nothing to show.
 */
export function sentContextOverview(
  message: {
    readonly text: string;
    readonly context?: Pick<OrchestrationMessageContext, "records"> | undefined;
  },
  acknowledged: boolean,
): {
  readonly entries: readonly SentContextBlock[];
  readonly records: ReadonlyArray<ComposerContextRecord>;
} | null {
  if (!acknowledged) return null;
  const resolved = sentMessageContext(message);
  return { entries: sentContextBlocks(resolved), records: resolved.records };
}
