import type {
  OrchestrationV2GetTurnItemResult,
  OrchestrationV2ProviderSwitchPreview,
  OrchestrationV2ProviderSwitchSource,
} from "@weave/contracts";

/** How many of the sampled items the switch includes and leaves out, beside the true totals. */
export function describeSwitchSample(
  preview: Pick<OrchestrationV2ProviderSwitchPreview, "coverage"> & {
    readonly sources: ReadonlyArray<OrchestrationV2ProviderSwitchSource>;
  },
) {
  const { coverage, sources } = preview;
  const total = coverage.carriedMessages + coverage.omittedMessages;
  const sampledIncluded = sources.filter((source) => source.disposition === "carried").length;
  return {
    sampled: sources.length,
    sampledIncluded,
    sampledLeftOut: sources.length - sampledIncluded,
    totals: `Of ${total} ${total === 1 ? "message" : "messages"}, ${coverage.carriedMessages} included and ${coverage.omittedMessages} left out`,
  };
}

export type SwitchSourceDetail =
  | { readonly state: "ready"; readonly text: string }
  | { readonly state: "unavailable" }
  | { readonly state: "mismatch" };

/**
 * One sampled item's text as the server returned it. An answer for another thread or another
 * kind of item than the sample named is refused rather than shown as that item.
 */
export function switchSourceDetail(
  source: OrchestrationV2ProviderSwitchSource,
  result: OrchestrationV2GetTurnItemResult,
): SwitchSourceDetail {
  const { item } = result;
  if (item === null) return { state: "unavailable" };
  if (item.threadId !== source.threadId || item.id !== source.itemId || item.type !== source.kind)
    return { state: "mismatch" };
  switch (item.type) {
    case "user_message":
    case "assistant_message":
      return item.textOmitted === undefined && item.text.trim() !== ""
        ? { state: "ready", text: item.text }
        : { state: "unavailable" };
    case "proposed_plan":
      return item.markdown.trim() === ""
        ? { state: "unavailable" }
        : { state: "ready", text: item.markdown };
    default:
      return { state: "mismatch" };
  }
}

export const SWITCH_SOURCE_KIND_LABELS = {
  user_message: "You",
  assistant_message: "Assistant",
  proposed_plan: "Plan",
} as const;
