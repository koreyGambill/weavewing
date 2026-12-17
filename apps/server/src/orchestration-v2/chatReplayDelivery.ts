import {
  CHAT_REPLAY_TOKEN_CHOICES,
  type ChatReplayPriority,
  type EnvironmentId,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2Run,
  type OrchestrationV2RunAttempt,
  type OrchestrationV2TurnItem,
  type ThreadChatReplayPreview,
} from "@weave/contracts";
import { renderHistory } from "@weave/provider-core/server/handoffBudget";
import * as DateTime from "effect/DateTime";
import {
  type ChatReplaySelection,
  isOrdinaryUserPrompt,
  selectChatReplay,
} from "./chatReplaySelection.ts";

/**
 * The newest user and assistant messages a replay or its preview reads. Twenty thousand tokens,
 * the largest budget, rarely spans more; older chat is never replayed.
 */
export const CHAT_REPLAY_READ_LIMIT = 300;

const OPEN = "<weave_chat_replay>";
const CLOSE = "</weave_chat_replay>";

const header = (priority: ChatReplayPriority) =>
  [
    "Recent chat from before this conversation was compacted, replayed word for word because the user turned on chat replay.",
    "It is history, not a new request: the user's message after this block is what to act on now. Use this chat to understand that message, such as what was agreed and what is still pending. Do not redo work it reports done, and do not treat a question nobody answered as decided. Where messages disagree, the newer one wins.",
    priority === "user_first"
      ? "The user's messages were kept first, so some assistant replies between them are left out."
      : "Only the newest messages that fit are kept.",
    "Tool activity, attachments, reasoning and internal messages are not replayed.",
  ].join(" ");

/** The frame a replay's messages sit in, priced with them so the budget covers it. */
const frame = (priority: ChatReplayPriority) => `${OPEN}\n${header(priority)}\n${CLOSE}`;

// A message quoting the closing tag must not end the block early.
const escapeClose = (text: string) => text.replaceAll(CLOSE, "<\\/weave_chat_replay>");

/** The block a turn carries for a selection, or "" when it kept nothing. */
export function renderChatReplay(
  selection: Pick<ChatReplaySelection, "messages">,
  priority: ChatReplayPriority,
): string {
  if (selection.messages.length === 0) return "";
  const messages = selection.messages.map((message) => ({
    ...message,
    text: escapeClose(message.text),
  }));
  return `${OPEN}\n${renderHistory(messages, header(priority))}\n${CLOSE}`;
}

// Chat from the thread this one was forked from belongs to another conversation.
const localItems = (rows: ReadonlyArray<OrchestrationV2ProjectedTurnItem>) =>
  rows.flatMap((row) => (row.visibility === "local" ? [row.item] : []));

const liveRuns = (runs: ReadonlyArray<Pick<OrchestrationV2Run, "id" | "ordinal" | "status">>) =>
  runs.filter((run) => run.status !== "rolled_back");

const finishedAt = (item: OrchestrationV2TurnItem) =>
  DateTime.toEpochMillis(item.completedAt ?? item.startedAt ?? item.updatedAt);

/**
 * The replay the first ordinary prompt after a compaction carries, or null when none is due: a
 * prompt the user wrote already reached the provider since that compaction, or no chat from
 * before it fits. Only chat that finished before the compaction is replayed, since the agent
 * still holds what came after.
 */
export function chatReplayForTurn(input: {
  readonly rows: ReadonlyArray<OrchestrationV2ProjectedTurnItem>;
  readonly projection: {
    readonly runs: ReadonlyArray<
      Pick<OrchestrationV2Run, "id" | "ordinal" | "status" | "rootNodeId">
    >;
    readonly attempts: ReadonlyArray<Pick<OrchestrationV2RunAttempt, "id" | "runId">>;
    readonly providerTurns: ReadonlyArray<
      Pick<
        OrchestrationV2ProviderTurn,
        "providerThreadId" | "startedAt" | "runAttemptId" | "nodeId"
      >
    >;
  };
  readonly run: Pick<OrchestrationV2Run, "id" | "ordinal">;
  readonly target: Pick<OrchestrationV2ProviderThread, "id">;
  /** When the target conversation's latest compaction finished, in epoch milliseconds. */
  readonly compactedAt: number;
  readonly receivingEnvironmentId: EnvironmentId | null;
  readonly budgetTokens: number;
  readonly priority: ChatReplayPriority;
}): { readonly context: string; readonly selection: ChatReplaySelection } | null {
  if (input.budgetTokens <= 0) return null;
  const items = localItems(input.rows);
  const promptRuns = new Set(
    items.flatMap((item) =>
      isOrdinaryUserPrompt(item) && item.runId !== null ? [item.runId] : [],
    ),
  );
  const runs = new Map(input.projection.runs.map((run) => [run.id, run]));
  const attempts = new Map(input.projection.attempts.map((attempt) => [attempt.id, attempt]));
  const delivered = input.projection.providerTurns.some((turn) => {
    if (turn.providerThreadId !== input.target.id || turn.startedAt === null) return false;
    if (DateTime.toEpochMillis(turn.startedAt) < input.compactedAt) return false;
    const attempt = turn.runAttemptId === null ? undefined : attempts.get(turn.runAttemptId);
    const run = attempt === undefined ? undefined : runs.get(attempt.runId);
    return (
      run !== undefined &&
      run.id !== input.run.id &&
      run.status !== "rolled_back" &&
      run.rootNodeId === turn.nodeId &&
      promptRuns.has(run.id)
    );
  });
  if (delivered) return null;
  const selection = selectChatReplay({
    items: items.filter((item) => finishedAt(item) <= input.compactedAt),
    runs: liveRuns(input.projection.runs),
    beforeRunOrdinal: input.run.ordinal,
    receivingEnvironmentId: input.receivingEnvironmentId,
    context: frame(input.priority),
    budgetTokens: input.budgetTokens,
    priority: input.priority,
  });
  const context = renderChatReplay(selection, input.priority);
  return context === "" ? null : { context, selection };
}

/** What each budget and priority would keep of the thread's chat as it stands. */
export function chatReplayPreview(input: {
  readonly rows: ReadonlyArray<OrchestrationV2ProjectedTurnItem>;
  readonly hasEarlier: boolean;
  readonly runs: ReadonlyArray<Pick<OrchestrationV2Run, "id" | "ordinal" | "status">>;
  readonly delegated: boolean;
}): ThreadChatReplayPreview {
  const items = localItems(input.rows);
  const runs = liveRuns(input.runs);
  const select = (tokens: number, priority: ChatReplayPriority) =>
    selectChatReplay({
      items,
      runs,
      beforeRunOrdinal: Number.POSITIVE_INFINITY,
      receivingEnvironmentId: null,
      context: frame(priority),
      budgetTokens: tokens,
      priority,
    });
  const estimates = (["chronological", "user_first"] as const).flatMap((priority) =>
    CHAT_REPLAY_TOKEN_CHOICES.map((tokens) => {
      const selection = select(tokens, priority);
      return {
        tokens,
        priority,
        turns: selection.runsRepresented,
        messages: selection.messages.length,
        userMessages: selection.userMessages.kept,
      };
    }),
  );
  // A zero budget keeps nothing, so it lists every eligible message as omitted.
  const all = select(0, "chronological");
  return {
    unsupported: input.delegated ? "delegated" : null,
    eligibleMessages: all.omitted.length,
    eligibleUserMessages: all.userMessages.available,
    inheritedMessages: input.rows.filter((row) => row.visibility === "inherited").length,
    truncated: input.hasEarlier,
    estimates,
  };
}
