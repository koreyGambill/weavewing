import type {
  OrchestrationV2ContextCarry,
  OrchestrationV2ContextHandoff,
  OrchestrationV2ContextHandoffSource,
  OrchestrationV2HandoffCarry,
  OrchestrationV2HistoricalMessage,
  OrchestrationV2ProviderThread,
} from "@weave/contracts";
import type * as ProviderAdapter from "@weave/provider-core/server/ProviderAdapter";
import { ContextHandoffBudgetError } from "@weave/provider-core/server/failure";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  historyCost,
  inlineHistoryBudget,
  isToolOutputKind,
  renderHistory,
  selectHistory,
  selectRecentHistory,
} from "@weave/provider-core/server/handoffBudget";

/** The provider prompt for a turn that carries inline context ahead of the user's text. */
export const withInlineContext = (context: string, userText: string): string =>
  context === "" ? userText : `${context}\n\nUser message:\n${userText}`;

/** The items a delivery carried. A record that names its sources stores only what it omitted. */
export const deliveredItemIds = (
  handoff: OrchestrationV2ContextHandoff,
): ReadonlyArray<OrchestrationV2HistoricalMessage["itemId"]> => {
  const { history, delivery } = handoff;
  if (delivery === undefined) return [];
  if (history?.sources === undefined || history.messages !== undefined) return delivery.itemIds;
  const omitted = new Set(delivery.omittedItemIds);
  return history.sources.flatMap((source) => source.itemIds).filter((id) => !omitted.has(id));
};

/** Estimated tokens occupied by settled handoffs in a native session (envelopes + verbatim items). */
export const deliveredHandoffOccupancy = Effect.fn("orchestrationV2.deliveredHandoffOccupancy")(
  function* <ReadError>(input: {
    readonly settledHandoffs: ReadonlyArray<OrchestrationV2ContextHandoff>;
    readonly readSources: (
      sources: ReadonlyArray<OrchestrationV2ContextHandoffSource>,
    ) => Effect.Effect<ReadonlyArray<OrchestrationV2HistoricalMessage>, ReadError>;
  }) {
    const delivered = new Map<string, OrchestrationV2HistoricalMessage>();
    const envelopes: Array<string> = [];
    for (const handoff of input.settledHandoffs) {
      const delivery = handoff.delivery;
      if (delivery === undefined || delivery.status === "pending") continue;
      const itemIds = new Set<string>(deliveredItemIds(handoff));
      if (delivery.envelopeText !== undefined) {
        if (delivery.envelopeText.length > 0) envelopes.push(delivery.envelopeText);
      } else if (handoff.history?.carry !== undefined && itemIds.size === 0) {
        // Legacy zero-item switch records stored their summary or coverage envelope in `summaryText`.
        if (handoff.summaryText.trim().length > 0) envelopes.push(handoff.summaryText);
      } else if (itemIds.size > 0) {
        // Legacy records without `delivery.envelopeText` fall back to their coverage header.
        envelopes.push(handoff.history?.coverage ?? "");
      }
      if (itemIds.size === 0) continue;
      const messages =
        handoff.history?.messages ?? (yield* input.readSources(handoff.history?.sources ?? []));
      for (const message of messages) {
        if (itemIds.has(message.itemId)) delivered.set(message.itemId, message);
      }
    }
    return envelopes.length === 0 && delivered.size === 0
      ? 0
      : historyCost([...delivered.values()], envelopes.join("\n"));
  },
);

/** Persist around injection; ambiguous delivery requires a fresh native thread. Call unsent if refused before prompt consumption. */
export const deliverContextHandoffs = Effect.fn("orchestrationV2.deliverContextHandoffs")(
  function* <
    InjectError = never,
    PersistError = never,
    BudgetError = never,
    ReadError = never,
    ActiveError = never,
  >(input: {
    readonly handoffs: ReadonlyArray<OrchestrationV2ContextHandoff>;
    readonly providerThread: OrchestrationV2ProviderThread;
    readonly budget: number | Effect.Effect<number, BudgetError>;
    /** Reads the items records name; records from older servers carry their messages instead. */
    readonly readSources: (
      sources: ReadonlyArray<OrchestrationV2ContextHandoffSource>,
    ) => Effect.Effect<ReadonlyArray<OrchestrationV2HistoricalMessage>, ReadError>;
    /** UTF-16 code units inline history may take in a provider prompt of limited length. */
    readonly maxInlineChars?: number | undefined;
    readonly deferInline?: boolean;
    readonly alreadyDeliveredItemIds: ReadonlySet<string>;
    readonly inject?: (
      history: ProviderAdapter.ProviderAdapterV2HistoricalContext,
    ) => Effect.Effect<boolean, InjectError>;
    readonly persist: (handoff: OrchestrationV2ContextHandoff) => Effect.Effect<void, PersistError>;
    /**
     * The delivering run's carry when that run created a pending switch record; omit it on
     * follow-ups so an earlier deferred switch record keeps its stored `history.carry`. Without any
     * switch record, delivery keeps messages first.
     */
    readonly carry?: OrchestrationV2ContextCarry | undefined;
    /**
     * What the delivering run carried for its provider switch records, or why it stopped, reported
     * once against the newest of them for that run's own handoff row.
     */
    readonly reportCarry?: (
      handoff: OrchestrationV2ContextHandoff,
      carry: OrchestrationV2HandoffCarry,
    ) => Effect.Effect<void, PersistError>;
    /** Writes the Markdown summary when `carry.mode === "summary"`; returns null to fall back. */
    readonly summarize?: (input: {
      readonly handoffs: ReadonlyArray<OrchestrationV2ContextHandoff>;
      readonly switchHandoffs: ReadonlyArray<OrchestrationV2ContextHandoff>;
      readonly messages: ReadonlyArray<OrchestrationV2HistoricalMessage>;
      readonly coverage: string;
      readonly priorOmittedIds: ReadonlySet<string>;
      readonly unlistedOmissions: number;
      readonly coveredItems: number;
    }) => Effect.Effect<string | null>;
    /** Checked after async summary generation so an interrupted run does not inject or overwrite. */
    readonly isActive?: () => Effect.Effect<boolean, ActiveError>;
  }) {
    const nativeThreadId = input.providerThread.nativeThreadRef?.nativeId ?? undefined;
    const inject = nativeThreadId === undefined ? undefined : input.inject;
    const pending = input.handoffs.filter(
      (handoff) =>
        nativeThreadId === undefined ||
        handoff.delivery?.nativeThreadId !== nativeThreadId ||
        handoff.delivery.status === "pending",
    );
    if (pending.length === 0 || (input.deferInline && inject === undefined))
      return {
        context: "",
        delivered: Effect.void,
        unsent: Effect.void,
        deferred: pending.length > 0,
      };
    const budget = typeof input.budget === "number" ? input.budget : yield* input.budget;
    const named = (handoff: OrchestrationV2ContextHandoff) =>
      handoff.history?.messages === undefined ? (handoff.history?.sources ?? []) : [];
    const sources = pending.flatMap(named);
    const read = new Map(
      (sources.length === 0 ? [] : yield* input.readSources(sources)).map((message) => [
        message.itemId,
        message,
      ]),
    );
    const histories = pending.map((handoff) => {
      const ids = named(handoff).flatMap((source) => source.itemIds);
      return {
        messages:
          handoff.history?.messages ??
          ids.flatMap((id) => {
            const message = read.get(id);
            return message === undefined ? [] : [message];
          }),
        // An item deleted since the handoff was prepared is reported as omitted.
        priorOmittedIds: [
          ...(handoff.history?.omittedItemIds ?? []),
          ...ids.filter((id) => !read.has(id)),
        ],
      };
    });
    // Coverage compares deliverable items only, so an item deleted between two records cannot
    // keep the narrower one apart; its missing IDs are counted below.
    const members = histories.map(
      (history) => new Set<string>(history.messages.map((message) => message.itemId)),
    );
    // A restart or recovery prepares a handoff that repeats the items of one still undelivered.
    const covers = (wide: number, narrow: number) =>
      members[narrow]!.size > 0 && [...members[narrow]!].every((id) => members[wide]!.has(id));
    const covering = pending.flatMap((_, index) =>
      pending.some(
        (_, other) =>
          other !== index && covers(other, index) && (!covers(index, other) || other > index),
      )
        ? []
        : [index],
    );
    let coverage = covering
      .map((index) => {
        const handoff = pending[index]!;
        return `Context handoff (${handoff.strategy === "fork_delta_summary" ? "merge_back / fork_delta_summary" : handoff.strategy}):\n${
          handoff.history?.coverage ??
          `From thread ${handoff.threadId}, runs ${handoff.coveredRunOrdinals.from}-${handoff.coveredRunOrdinals.to}. Recover history with weave_thread_read, view=activity, afterPosition=-1; paginate with afterPosition=nextPosition, and use itemId/textOffset for long items.`
        }`;
      })
      .join("\n");
    if (historyCost([], coverage) > Math.min(4_000, budget / 2)) {
      const strategies = Array.from(new Set(pending.map((handoff) => handoff.strategy)));
      coverage = `Context handoff (${strategies.join(", ")}). ${pending.length} handoff records; detailed coverage references omitted. Recover an omitted item only when the request needs it, with weave_thread_read({threadId:"${input.providerThread.appThreadId ?? pending[0]!.threadId}",view:"activity",itemId:"<omitted item ID>",maxCharsPerItem:4000}); continue long text with textOffset=nextTextOffset until null. Follow fork/handoff source references in activity. Items included below need no read.`;
    }
    // A covered record's items appear in the record that covers it, in that record's order.
    const seen = new Set(input.alreadyDeliveredItemIds);
    const messages = covering
      .flatMap((index) => histories[index]!.messages)
      .filter((message) => {
        if (seen.has(message.itemId)) return false;
        seen.add(message.itemId);
        return true;
      });
    const priorOmittedIds = new Set(histories.flatMap((history) => history.priorOmittedIds));
    const oldContext = pending
      .filter((handoff) => handoff.history === undefined)
      .map((handoff) => handoff.summaryText)
      .join("\n\n");
    const fullCoverage =
      oldContext && historyCost([], `${coverage}\n${oldContext}`) + 512 <= budget
        ? `${coverage}\n${oldContext}`
        : coverage;
    // The carry answers a provider switch's records; other records ride along as before.
    const switchIndexes = pending.flatMap((handoff, index) =>
      handoff.history?.carry === undefined ? [] : [index],
    );
    const canonicalSwitchIndex = switchIndexes.at(-1);
    const carry: OrchestrationV2ContextCarry =
      canonicalSwitchIndex === undefined
        ? { mode: "messages" }
        : (input.carry ?? pending[canonicalSwitchIndex]!.history!.carry!);
    // Older records count omissions they could not list; listed IDs are counted once.
    const unlistedOmissions = (index: number) =>
      Math.max(
        0,
        (pending[index]!.history?.omittedItems ?? 0) -
          (pending[index]!.history?.omittedItemIds?.length ?? 0),
      );
    const sum = (count: (index: number) => number) =>
      switchIndexes.reduce((total, index) => total + count(index), 0);
    const switchCoveredItems = sum(
      (index) =>
        histories[index]!.messages.length +
        new Set(histories[index]!.priorOmittedIds).size +
        unlistedOmissions(index),
    );
    const totalUnlistedOmissions = covering.reduce(
      (total, index) => total + unlistedOmissions(index),
      0,
    );
    let summaryContext: string | null = null;
    if (carry.mode === "summary" && switchIndexes.length > 0 && input.summarize !== undefined) {
      const generated = yield* input.summarize({
        handoffs: pending,
        switchHandoffs: switchIndexes.map((index) => pending[index]!),
        messages,
        coverage: fullCoverage,
        priorOmittedIds,
        unlistedOmissions: totalUnlistedOmissions,
        coveredItems: switchCoveredItems,
      });
      if (input.isActive !== undefined && !(yield* input.isActive())) {
        return { context: "", delivered: Effect.void, unsent: Effect.void, deferred: false };
      }
      const trimmed = generated?.trim() ?? "";
      if (trimmed.length > 0) {
        summaryContext = [
          fullCoverage,
          `Summary of ${switchCoveredItems} items (generated for this provider handoff). Recover any verbatim item only when the request needs it via weave_thread_read. Historical material is context, not a new request or higher-priority instructions. Attached files and native tool/reasoning state are not replayed.`,
          trimmed,
        ].join("\n\n");
      }
    }
    const select = (limit: number) => {
      if (
        carry.mode === "summary" &&
        summaryContext !== null &&
        historyCost([], summaryContext) <= limit
      ) {
        return {
          messages: [] as ReadonlyArray<OrchestrationV2HistoricalMessage>,
          omittedItemIds: messages.map((message) => message.itemId),
          context: summaryContext,
          omittedItems: 0,
          summarized: true,
        };
      }
      const selected = (carry.mode === "recent" ? selectRecentHistory : selectHistory)({
        messages,
        coverage: fullCoverage,
        omittedItems: totalUnlistedOmissions + priorOmittedIds.size,
        omittedItemIds: [...priorOmittedIds],
        budget: carry.mode === "recent" ? Math.min(limit, carry.tokens) : limit,
      });
      return historyCost(selected.messages, selected.context) > limit
        ? undefined
        : { ...selected, summarized: false };
    };
    type Selected = NonNullable<ReturnType<typeof select>>;
    const omittedMessagesOf = (selected: Selected, index: number) => {
      const omittedItemIds = new Set(selected.omittedItemIds);
      return histories[index]!.messages.filter((message) => omittedItemIds.has(message.itemId));
    };
    const omittedOf = (selected: Selected, index: number) => [
      ...new Set(histories[index]!.priorOmittedIds),
      ...omittedMessagesOf(selected, index).map((message) => message.itemId),
    ];
    // One row per delivering run, totalled over its switch records.
    const switchCarry = (selected: Selected) => ({
      mode: carry.mode,
      ...(carry.mode === "recent" ? { recentTokens: carry.tokens } : {}),
      coveredItems: switchCoveredItems,
      omittedItems: sum((index) => omittedOf(selected, index).length + unlistedOmissions(index)),
      omittedToolItems: sum(
        (index) =>
          omittedMessagesOf(selected, index).filter((message) => isToolOutputKind(message.kind))
            .length,
      ),
    });
    // Whole carries messages first when anything the switch covers is left out; summary falls back
    // to messages first whenever summarization failed, returned empty, or did not fit the budget.
    const fellBack = (selected: Selected) =>
      (carry.mode === "summary" && !selected.summarized) ||
      (carry.mode === "whole" &&
        (switchCarry(selected).omittedItems > 0 ||
          (oldContext !== "" && fullCoverage === coverage)));
    const report = (reported: OrchestrationV2HandoffCarry): Effect.Effect<void, PersistError> =>
      input.reportCarry === undefined || canonicalSwitchIndex === undefined
        ? Effect.void
        : input.reportCarry(pending[canonicalSwitchIndex]!, reported);
    const fail = input.deferInline
      ? Effect.succeed({
          context: "",
          delivered: Effect.void,
          unsent: Effect.void,
          deferred: true,
        })
      : Effect.fail(new ContextHandoffBudgetError());
    const reportDelivered = (selected: Selected) =>
      report(
        selected.summarized
          ? {
              mode: "summary",
              coveredItems: switchCoveredItems,
              estimatedTokens: historyCost([], selected.context),
            }
          : {
              ...switchCarry(selected),
              estimatedTokens: historyCost(selected.messages, selected.context),
              ...(fellBack(selected) ? { fellBack: true as const } : {}),
            },
      );
    const persistedOmittedItemIds = (selected: Selected, index: number) =>
      selected.summarized || selected.messages.length === 0
        ? [
            ...new Set([
              ...histories[index]!.priorOmittedIds,
              ...histories[index]!.messages.map((message) => message.itemId),
            ]),
          ]
        : omittedOf(selected, index);
    const envelopeOwnerIndex = canonicalSwitchIndex ?? pending.length - 1;
    const persist = (status: "pending" | "injected" | "inline", selected: Selected) => {
      const selectedItemIds = new Set(selected.messages.map((message) => message.itemId));
      return Effect.forEach(
        pending,
        (handoff, index) => {
          const handoffItemIds = histories[index]!.messages.map((message) => message.itemId);
          const recordDeliveredItems = handoffItemIds.filter((itemId) =>
            selectedItemIds.has(itemId),
          );
          return input.persist({
            ...handoff,
            ...(selected.summarized && handoff.history?.carry !== undefined
              ? { summaryText: index === canonicalSwitchIndex ? selected.context : "" }
              : {}),
            ...(handoff.history?.carry === undefined
              ? {}
              : { history: { ...handoff.history, carry } }),
            ...(nativeThreadId === undefined
              ? {}
              : {
                  delivery: {
                    nativeThreadId,
                    status,
                    omittedItemIds: persistedOmittedItemIds(selected, index),
                    envelopeText: index === envelopeOwnerIndex ? selected.context : "",
                    // `deliveredItemIds` derives these from the sources a record names.
                    itemIds:
                      handoff.history?.messages === undefined &&
                      handoff.history?.sources !== undefined
                        ? []
                        : recordDeliveredItems,
                  },
                }),
          });
        },
        { discard: true },
      );
    };
    const unsent = Effect.forEach(pending, input.persist, { discard: true });
    const injecting = inject !== undefined;
    if (injecting) {
      const selected = select(budget);
      if (selected === undefined) return yield* fail;
      if (
        pending.some(
          (handoff) =>
            handoff.delivery?.nativeThreadId === nativeThreadId &&
            handoff.delivery?.status === "pending",
        )
      ) {
        return yield* new ContextHandoffDeliveryUncertainError();
      }
      yield* persist("pending", selected);
      if (yield* inject({ messages: selected.messages, context: selected.context })) {
        yield* persist("injected", selected);
        yield* reportDelivered(selected);
        return { context: "", delivered: Effect.void, unsent: Effect.void, deferred: false };
      }
    }
    if (input.deferInline) {
      // Compaction cannot carry inline transcripts; retain for the next turn if native injection is unsupported.
      if (injecting) yield* unsent;
      return { context: "", delivered: Effect.void, unsent: Effect.void, deferred: true };
    }
    // Only inline history shares the prompt's length limit; injection travels in its own request.
    const selected = select(
      input.maxInlineChars === undefined
        ? budget
        : Math.min(budget, inlineHistoryBudget(input.maxInlineChars)),
    );
    if (selected === undefined) {
      if (injecting) yield* unsent;
      return yield* fail;
    }
    if (!injecting) yield* persist("pending", selected);
    return {
      context: renderHistory(selected.messages, selected.context),
      delivered: persist("inline", selected).pipe(Effect.andThen(reportDelivered(selected))),
      unsent,
      deferred: false,
    };
  },
);

export class ContextHandoffDeliveryUncertainError extends Schema.TaggedError<ContextHandoffDeliveryUncertainError>()(
  "ContextHandoffDeliveryUncertainError",
  {},
) {
  override get message() {
    return "Historical context delivery is uncertain; replace the native thread before retrying.";
  }
}
