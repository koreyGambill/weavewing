import type {
  OrchestrationV2GetTurnItemResult,
  OrchestrationV2ProviderSwitchPreview,
  OrchestrationV2ProviderSwitchSource,
  ThreadId,
} from "@weave/contracts";

/** Characters of one item shown before the user asks for the rest. */
export const SOURCE_DETAIL_MAX_CHARS = 8_000;

const KIND_LABELS = {
  user_message: "Your message",
  assistant_message: "Agent reply",
  proposed_plan: "Plan",
} as const;

const DISPOSITION_LABELS = { carried: "Included", omitted: "Left out" } as const;

function countOf(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

/** What the switch includes and leaves out, each beside the conversation's totals. */
export function sourceCountRows(coverage: OrchestrationV2ProviderSwitchPreview["coverage"]) {
  const totalTools = coverage.carriedToolItems + coverage.omittedToolItems;
  const parts = (messages: number, tools: number, unreadable = 0) =>
    [
      countOf(messages, "message"),
      ...(totalTools === 0 ? [] : [countOf(tools, "tool result")]),
      ...(unreadable === 0 ? [] : [`${unreadable} unreadable`]),
    ].join(" · ");
  return [
    {
      label: "Included",
      value: parts(coverage.carriedMessages, coverage.carriedToolItems),
    },
    {
      label: "Left out",
      value: parts(coverage.omittedMessages, coverage.omittedToolItems, coverage.unavailableItems),
    },
    {
      label: "Total",
      value: parts(
        coverage.carriedMessages + coverage.omittedMessages,
        totalTools,
        coverage.unavailableItems,
      ),
    },
  ];
}

/**
 * The preview's sampled items as rows. A row opens only for the switching thread, so a request
 * never reads another thread's item; older servers send no sample.
 */
export function sourceSampleRows(
  preview: OrchestrationV2ProviderSwitchPreview,
  threadId: ThreadId,
) {
  return (preview.sources ?? []).map((source) => ({
    source,
    label: KIND_LABELS[source.kind],
    disposition: DISPOSITION_LABELS[source.disposition],
    openable: source.threadId === threadId,
  }));
}

/** The item a user opened, only while the plan it was opened on is still the one shown. */
export function selectedSource(
  selection: { readonly planId: string; readonly itemId: string } | null,
  preview: OrchestrationV2ProviderSwitchPreview,
  threadId: ThreadId,
): OrchestrationV2ProviderSwitchSource | null {
  if (selection === null || selection.planId !== preview.planId) return null;
  return (
    preview.sources?.find(
      (source) => source.threadId === threadId && source.itemId === selection.itemId,
    ) ?? null
  );
}

export type SourceDetailView =
  | { readonly status: "loading" }
  | { readonly status: "unavailable" | "mismatch"; readonly message: string }
  | {
      readonly status: "ready";
      readonly text: string;
      readonly totalChars: number;
      readonly truncated: boolean;
    };

/** One opened item as the review shows it, checked against what the preview named. */
export function sourceDetailView(
  source: OrchestrationV2ProviderSwitchSource,
  query: {
    readonly isPending: boolean;
    readonly failure: unknown;
    readonly data: OrchestrationV2GetTurnItemResult | null;
  },
  options: { readonly showAll?: boolean } = {},
): SourceDetailView {
  if (query.isPending && query.data === null) return { status: "loading" };
  if (query.failure !== null) {
    return { status: "unavailable", message: "This item couldn't be loaded. Try again later." };
  }
  if (query.data === null) return { status: "loading" };
  const { item } = query.data;
  if (item === null) {
    return { status: "unavailable", message: "This item is no longer in the conversation." };
  }
  if (item.threadId !== source.threadId || item.id !== source.itemId || item.type !== source.kind) {
    return { status: "mismatch", message: "This item no longer matches the preview." };
  }
  const body =
    item.type === "proposed_plan"
      ? item.markdown
      : item.type === "user_message" || item.type === "assistant_message"
        ? item.textOmitted === true
          ? null
          : item.text
        : null;
  if (body === null || body.trim() === "") {
    return { status: "unavailable", message: "This item's text isn't available here." };
  }
  const truncated = options.showAll !== true && body.length > SOURCE_DETAIL_MAX_CHARS;
  return {
    status: "ready",
    text: truncated ? body.slice(0, SOURCE_DETAIL_MAX_CHARS) : body,
    totalChars: body.length,
    truncated,
  };
}
