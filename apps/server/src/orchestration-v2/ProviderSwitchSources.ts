import {
  PROVIDER_SWITCH_SOURCES_MAX,
  type OrchestrationV2HistoricalMessage,
  type OrchestrationV2ProviderSwitchSource,
  type ThreadId,
} from "@weave/contracts";

/** The encoded size a preview's source sample may take, whatever the IDs' lengths. */
const MAX_BYTES = 2_048;

const KIND_PRIORITY: Record<OrchestrationV2ProviderSwitchSource["kind"], number> = {
  user_message: 0,
  proposed_plan: 1,
  assistant_message: 2,
};

const sampledKind = (kind: string): kind is OrchestrationV2ProviderSwitchSource["kind"] =>
  Object.hasOwn(KIND_PRIORITY, kind);

/**
 * Samples the items a switch carries and omits, without text, from the switching thread only.
 * Each group gets half the slots, ceding any it cannot fill; user messages rank before plans, then
 * replies, newest first. The sample is in conversation order.
 */
export const sampleSwitchSources = (input: {
  readonly threadId: ThreadId;
  readonly messages: ReadonlyArray<OrchestrationV2HistoricalMessage>;
  readonly carriedItemIds: ReadonlySet<string>;
  readonly omittedItemIds: ReadonlySet<string>;
}): ReadonlyArray<OrchestrationV2ProviderSwitchSource> => {
  const candidates = input.messages.flatMap((message, position) => {
    if (message.threadId !== input.threadId || !sampledKind(message.kind)) return [];
    const disposition = input.carriedItemIds.has(message.itemId)
      ? ("carried" as const)
      : input.omittedItemIds.has(message.itemId)
        ? ("omitted" as const)
        : undefined;
    if (disposition === undefined) return [];
    const source: OrchestrationV2ProviderSwitchSource = {
      threadId: message.threadId,
      itemId: message.itemId,
      kind: message.kind,
      disposition,
    };
    return [{ position, source }];
  });
  const ranked = (disposition: OrchestrationV2ProviderSwitchSource["disposition"]) =>
    candidates
      .filter((candidate) => candidate.source.disposition === disposition)
      .sort(
        (a, b) =>
          KIND_PRIORITY[a.source.kind] - KIND_PRIORITY[b.source.kind] || b.position - a.position,
      );
  const carried = ranked("carried");
  const omitted = ranked("omitted");
  const half = PROVIDER_SWITCH_SOURCES_MAX / 2;
  const carriedSlots = Math.min(
    carried.length,
    Math.max(half, PROVIDER_SWITCH_SOURCES_MAX - omitted.length),
  );
  const omittedSlots = Math.min(omitted.length, PROVIDER_SWITCH_SOURCES_MAX - carriedSlots);
  // Alternating keeps both groups represented when the byte budget runs out first.
  const ordered = Array.from({ length: Math.max(carriedSlots, omittedSlots) }, (_, index) => [
    ...(index < carriedSlots ? [carried[index]!] : []),
    ...(index < omittedSlots ? [omitted[index]!] : []),
  ]).flat();
  let bytes = 2;
  const admitted = ordered.filter((candidate) => {
    const size = Buffer.byteLength(JSON.stringify(candidate.source)) + 1;
    if (bytes + size > MAX_BYTES) return false;
    bytes += size;
    return true;
  });
  return admitted.sort((a, b) => a.position - b.position).map((candidate) => candidate.source);
};
