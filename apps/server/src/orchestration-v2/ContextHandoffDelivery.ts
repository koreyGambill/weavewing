import type {
  OrchestrationV2ContextHandoff,
  OrchestrationV2ContextHandoffSource,
  OrchestrationV2HistoricalMessage,
  OrchestrationV2ProviderThread,
} from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { ContextHandoffBudgetError } from "@t3tools/provider-core/server/failure";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  historyCost,
  inlineHistoryBudget,
  renderHistory,
  selectHistory,
} from "@t3tools/provider-core/server/handoffBudget";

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

/** Persist around injection; ambiguous delivery requires a fresh native thread. Call unsent if refused before prompt consumption. */
export const deliverContextHandoffs = Effect.fn("orchestrationV2.deliverContextHandoffs")(
  function* <
    InjectError = never,
    PersistError = never,
    BudgetError = never,
    ReadError = never,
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
  }) {
    const nativeThreadId = input.providerThread.nativeThreadRef?.nativeId ?? undefined;
    const pending = input.handoffs.filter(
      (handoff) =>
        nativeThreadId === undefined ||
        handoff.delivery?.nativeThreadId !== nativeThreadId ||
        handoff.delivery.status === "pending",
    );
    if (pending.length === 0 || (input.deferInline && input.inject === undefined))
      return { context: "", delivered: Effect.void, unsent: Effect.void };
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
          `From thread ${handoff.threadId}, runs ${handoff.coveredRunOrdinals.from}-${handoff.coveredRunOrdinals.to}. Recover history with t3_thread_read, view=activity, afterPosition=-1; paginate with afterPosition=nextPosition, and use itemId/textOffset for long items.`
        }`;
      })
      .join("\n");
    if (historyCost([], coverage) > Math.min(4_000, budget / 2)) {
      const strategies = Array.from(new Set(pending.map((handoff) => handoff.strategy)));
      coverage = `Context handoff (${strategies.join(", ")}). ${pending.length} handoff records; detailed coverage references omitted. Recover an omitted item only when the request needs it, with t3_thread_read({threadId:"${input.providerThread.appThreadId ?? pending[0]!.threadId}",view:"activity",itemId:"<omitted item ID>",maxCharsPerItem:4000}); continue long text with textOffset=nextTextOffset until null. Follow fork/handoff source references in activity. Items included below need no read.`;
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
    const select = (limit: number) => {
      const selected = selectHistory({
        messages,
        coverage: fullCoverage,
        // Older records count omissions they could not list; listed IDs are counted once.
        omittedItems:
          covering.reduce(
            (sum, index) =>
              sum +
              Math.max(
                0,
                (pending[index]!.history?.omittedItems ?? 0) -
                  (pending[index]!.history?.omittedItemIds?.length ?? 0),
              ),
            0,
          ) + priorOmittedIds.size,
        omittedItemIds: [...priorOmittedIds],
        budget: limit,
      });
      return historyCost(selected.messages, selected.context) > limit ? undefined : selected;
    };
    const fail = Effect.gen(function* () {
      if (input.deferInline) return { context: "", delivered: Effect.void, unsent: Effect.void };
      return yield* new ContextHandoffBudgetError();
    });
    const persist = (
      status: "pending" | "injected" | "inline",
      selected: NonNullable<ReturnType<typeof select>>,
    ) => {
      const omittedItemIds = new Set(selected.omittedItemIds);
      const selectedItemIds = new Set(selected.messages.map((message) => message.itemId));
      return Effect.forEach(
        pending,
        (handoff, index) => {
          const handoffItemIds = histories[index]!.messages.map((message) => message.itemId);
          return input.persist({
            ...handoff,
            ...(nativeThreadId === undefined
              ? {}
              : {
                  delivery: {
                    nativeThreadId,
                    status,
                    omittedItemIds: [
                      ...new Set(histories[index]!.priorOmittedIds),
                      ...handoffItemIds.filter((itemId) => omittedItemIds.has(itemId)),
                    ],
                    // `deliveredItemIds` derives these from the sources a record names.
                    itemIds:
                      handoff.history?.messages === undefined &&
                      handoff.history?.sources !== undefined
                        ? []
                        : handoffItemIds.filter((itemId) => selectedItemIds.has(itemId)),
                  },
                }),
          });
        },
        { discard: true },
      );
    };
    const unsent = Effect.forEach(pending, input.persist, { discard: true });
    const inject = nativeThreadId === undefined ? undefined : input.inject;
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
        return { context: "", delivered: Effect.void, unsent: Effect.void };
      }
    }
    if (input.deferInline) {
      // Compaction cannot carry inline transcripts; retain for the next turn if native injection is unsupported.
      if (injecting) yield* unsent;
      return { context: "", delivered: Effect.void, unsent: Effect.void };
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
      delivered: persist("inline", selected),
      unsent,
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
