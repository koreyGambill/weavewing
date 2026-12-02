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
  renderHistory,
  selectHistory,
} from "@t3tools/provider-core/server/handoffBudget";

/** The provider prompt for a turn that carries inline context ahead of the user's text. */
export const withInlineContext = (context: string, userText: string): string =>
  context === "" ? userText : `${context}\n\nUser message:\n${userText}`;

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
    /** Reads the items a record names; records from older servers carry their messages instead. */
    readonly readSources: (
      sources: ReadonlyArray<OrchestrationV2ContextHandoffSource>,
    ) => Effect.Effect<ReadonlyArray<OrchestrationV2HistoricalMessage>, ReadError>;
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
    // A restart mid-run prepares a handoff that repeats the runs of one still undelivered.
    const coverageSource = (handoff: OrchestrationV2ContextHandoff) =>
      handoff.history?.coverage.split(" Covered app runs:")[0] ?? handoff.threadId;
    const covers = (wide: OrchestrationV2ContextHandoff, narrow: OrchestrationV2ContextHandoff) =>
      wide.strategy === narrow.strategy &&
      coverageSource(wide) === coverageSource(narrow) &&
      wide.coveredRunOrdinals.from <= narrow.coveredRunOrdinals.from &&
      wide.coveredRunOrdinals.to >= narrow.coveredRunOrdinals.to;
    let coverage = pending
      .filter(
        (handoff, index) =>
          !pending.some(
            (other, otherIndex) =>
              otherIndex !== index &&
              covers(other, handoff) &&
              (!covers(handoff, other) || otherIndex > index),
          ),
      )
      .map(
        (handoff) =>
          `Context handoff (${handoff.strategy === "fork_delta_summary" ? "merge_back / fork_delta_summary" : handoff.strategy}):\n${
            handoff.history?.coverage ??
            `From thread ${handoff.threadId}, runs ${handoff.coveredRunOrdinals.from}-${handoff.coveredRunOrdinals.to}. Recover history with t3_thread_read, view=activity, afterPosition=-1; paginate with afterPosition=nextPosition, and use itemId/textOffset for long items.`
          }`,
      )
      .join("\n");
    if (historyCost([], coverage) > Math.min(4_000, budget / 2)) {
      const strategies = Array.from(new Set(pending.map((handoff) => handoff.strategy)));
      coverage = `Context handoff (${strategies.join(", ")}). ${pending.length} handoff records; detailed coverage references omitted. Recover an omitted item only when the request needs it, with t3_thread_read({threadId:"${input.providerThread.appThreadId ?? pending[0]!.threadId}",view:"activity",itemId:"<omitted item ID>",maxCharsPerItem:4000}); continue long text with textOffset=nextTextOffset until null. Follow fork/handoff source references in activity. Items included below need no read.`;
    }
    const histories = yield* Effect.forEach(pending, (handoff) => {
      const history = handoff.history;
      if (history?.sources === undefined || history.messages !== undefined)
        return Effect.succeed({ messages: history?.messages ?? [], missingItemIds: [] });
      const sourceIds = history.sources.flatMap((source) => source.itemIds);
      return input.readSources(history.sources).pipe(
        Effect.map((messages) => {
          const found = new Set<string>(messages.map((message) => message.itemId));
          // An item deleted since the handoff was prepared is reported as omitted.
          return { messages, missingItemIds: sourceIds.filter((id) => !found.has(id)) };
        }),
      );
    });
    const priorOmittedIds = pending.map((handoff, index) => [
      ...(handoff.history?.omittedItemIds ?? []),
      ...histories[index]!.missingItemIds,
    ]);
    const seen = new Set(input.alreadyDeliveredItemIds);
    const messages = histories
      .flatMap((history) => history.messages)
      .filter((message) => {
        if (seen.has(message.itemId)) return false;
        seen.add(message.itemId);
        return true;
      });
    const oldContext = pending
      .filter((handoff) => handoff.history === undefined)
      .map((handoff) => handoff.summaryText)
      .join("\n\n");
    const fullCoverage =
      oldContext && historyCost([], `${coverage}\n${oldContext}`) + 512 <= budget
        ? `${coverage}\n${oldContext}`
        : coverage;
    const selected = selectHistory({
      messages,
      coverage: fullCoverage,
      omittedItems: pending.reduce(
        (sum, handoff, index) =>
          sum + (handoff.history?.omittedItems ?? 0) + histories[index]!.missingItemIds.length,
        0,
      ),
      omittedItemIds: priorOmittedIds.flat(),
      budget,
    });
    if (historyCost(selected.messages, selected.context) > budget) {
      if (input.deferInline) return { context: "", delivered: Effect.void, unsent: Effect.void };
      return yield* new ContextHandoffBudgetError();
    }
    const omittedItemIds = new Set(selected.omittedItemIds);
    const persist = (status: "pending" | "injected" | "inline") =>
      Effect.forEach(
        pending,
        (handoff, index) => {
          const handoffItemIds = new Set(
            histories[index]!.messages.map((message) => message.itemId),
          );
          return input.persist({
            ...handoff,
            ...(nativeThreadId === undefined
              ? {}
              : {
                  delivery: {
                    nativeThreadId,
                    status,
                    omittedItemIds: [
                      ...priorOmittedIds[index]!,
                      ...[...handoffItemIds].filter((itemId) => omittedItemIds.has(itemId)),
                    ],
                    itemIds: selected.messages
                      .filter((message) => handoffItemIds.has(message.itemId))
                      .map((message) => message.itemId),
                  },
                }),
          });
        },
        { discard: true },
      );
    if (input.inject !== undefined && nativeThreadId !== undefined) {
      if (
        pending.some(
          (handoff) =>
            handoff.delivery?.nativeThreadId === nativeThreadId &&
            handoff.delivery.status === "pending",
        )
      ) {
        return yield* new ContextHandoffDeliveryUncertainError();
      }
      yield* persist("pending");
      const injected = yield* input.inject({
        messages: selected.messages,
        context: selected.context,
      });
      if (injected) {
        yield* persist("injected");
        return { context: "", delivered: Effect.void, unsent: Effect.void };
      }
    } else {
      yield* persist("pending");
    }
    if (input.deferInline) {
      // Compaction cannot carry inline transcripts; retain for the next turn if native injection is unsupported.
      yield* Effect.forEach(pending, input.persist, { discard: true });
      return { context: "", delivered: Effect.void, unsent: Effect.void };
    }
    return {
      context: renderHistory(selected.messages, selected.context),
      delivered: persist("inline"),
      unsent: Effect.forEach(pending, input.persist, { discard: true }),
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
