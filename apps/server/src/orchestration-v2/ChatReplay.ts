import {
  isDelegatedAppThread,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2ThreadProjection,
  ThreadInsightsError,
  type ThreadChatReplayGetInput,
  type ThreadChatReplayPreview,
  type TurnItemId,
} from "@weave/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import {
  CHAT_REPLAY_READ_LIMIT,
  CHAT_REPLAY_USER_MESSAGES,
  chatReplayPreview,
  finishedAt,
} from "./chatReplayDelivery.ts";
import { replayedRole } from "./chatReplaySelection.ts";
import { contextBoundaryOrdinal } from "./contextBoundary.ts";
import { ProjectionStoreV2, type ProjectionStoreV2Shape } from "./ProjectionStore.ts";

/** Rows read at once while looking for the user's messages. */
const USER_ROWS_PAGE = 50;

type Row = Pick<OrchestrationV2ProjectedTurnItem, "visibility" | "item">;

/**
 * The thread's newest messages and the user's own newest, oldest first, and the boundary before
 * which none belongs to the current conversation. Preview and delivery read both here so they agree
 * on what is eligible.
 */
export const readChatReplaySource = Effect.fn("readChatReplaySource")(function* (
  store: Pick<
    ProjectionStoreV2Shape,
    "getNewestReplayRows" | "getUserReplayRows" | "getRepliesBefore" | "getMessagesById"
  >,
  thread: Pick<OrchestrationV2ThreadProjection["thread"], "id" | "contextRewind">,
  runs: ReadonlyArray<
    Parameters<typeof contextBoundaryOrdinal>[0]["runs"][number] &
      Pick<OrchestrationV2ThreadProjection["runs"][number], "id">
  >,
  /** Only chat of earlier runs that finished by then can be replayed. */
  until = { runOrdinal: Infinity, compactedAt: Infinity },
) {
  const page = yield* store.getNewestReplayRows(thread.id, CHAT_REPLAY_READ_LIMIT);
  const freshRuns = runs.filter((run) => run.freshContext === true);
  const prompts = yield* store.getMessagesById(
    thread.id,
    freshRuns.map((run) => run.userMessageId),
  );
  const scheduledPromptIds = new Set(
    [...prompts.values()]
      .filter(
        (prompt) =>
          prompt.scheduledTaskId !== undefined || prompt.origin?.kind === "scheduled-task",
      )
      .map((prompt) => prompt.id),
  );
  const scheduledRunIds = new Set(
    freshRuns.filter((run) => scheduledPromptIds.has(run.userMessageId)).map((run) => run.id),
  );
  const fromRunOrdinal = contextBoundaryOrdinal({
    thread,
    runs,
    isScheduledFreshRun: (run) =>
      run.freshContext === true && scheduledPromptIds.has(run.userMessageId),
  });
  const rows = page.items.filter(
    ({ item }) => item.runId === null || !scheduledRunIds.has(item.runId),
  );
  const replayable = new Set(
    runs
      .filter(
        (run) =>
          run.status !== "rolled_back" &&
          run.ordinal >= fromRunOrdinal &&
          run.ordinal < until.runOrdinal &&
          !scheduledRunIds.has(run.id),
      )
      .map((run) => run.id),
  );
  const exclude = {
    runIds: runs.flatMap((run) => (replayable.has(run.id) ? [] : [run.id])),
    withoutRun: fromRunOrdinal > 0,
  };
  const saidBy =
    (role: "user" | "assistant") =>
    ({ visibility, item }: Row) =>
      visibility === "local" &&
      (item.runId === null ? !exclude.withoutRun : replayable.has(item.runId)) &&
      finishedAt(item) <= until.compactedAt &&
      replayedRole(item) === role;
  const isUsers = saidBy("user");

  // Rows that turn out not to count, such as `/compact`, must not use up the user's places.
  let fromUser = rows.filter(isUsers);
  if (page.hasEarlier && fromUser.length < CHAT_REPLAY_USER_MESSAGES) {
    fromUser = [];
    for (let before: TurnItemId | null = null; fromUser.length < CHAT_REPLAY_USER_MESSAGES;) {
      const found: Effect.Success<ReturnType<typeof store.getUserReplayRows>> =
        yield* store.getUserReplayRows(thread.id, { exclude, limit: USER_ROWS_PAGE, before });
      fromUser.push(...found.items.filter(isUsers));
      before = found.next;
      if (before === null) break;
    }
  }
  const inPage = new Set(rows.map(({ item }) => item.id));
  const older = fromUser
    .slice(0, CHAT_REPLAY_USER_MESSAGES)
    .filter(({ item }) => !inPage.has(item.id));
  // The page can cut off the question that its first message from the user answers.
  const firstReply = rows.findIndex(saidBy("assistant"));
  const firstFromUser = rows.findIndex(isUsers);
  const cutOff =
    page.hasEarlier && firstFromUser >= 0 && (firstReply < 0 || firstFromUser < firstReply)
      ? [rows[firstFromUser]!]
      : [];
  const replies = new Map<TurnItemId, (typeof rows)[number]>();
  for (let after = [...older, ...cutOff]; after.length > 0;) {
    const found = yield* store.getRepliesBefore(
      thread.id,
      after.map(({ item }) => item.id),
      exclude,
    );
    for (const row of found) if (saidBy("assistant")(row)) replies.set(row.item.id, row);
    // A reply that is never replayed is no question either, so look before it.
    after = found.filter(({ item }) => !replies.has(item.id));
  }
  const ahead = [
    ...older,
    ...[...replies.values()].filter(({ item }) => !inPage.has(item.id)),
  ].toSorted(
    (left, right) =>
      left.item.ordinal - right.item.ordinal || (left.item.id < right.item.id ? -1 : 1),
  );
  return {
    rows: [...ahead, ...rows],
    hasEarlier: page.hasEarlier,
    fromRunOrdinal,
    /** Whether the whole conversation was searched and holds nothing of the user's to replay. */
    nothingFromUser: fromUser.length === 0,
  };
});

export class ChatReplay extends Context.Service<
  ChatReplay,
  {
    readonly preview: (
      input: ThreadChatReplayGetInput,
    ) => Effect.Effect<ThreadChatReplayPreview, ThreadInsightsError>;
  }
>()("weave/orchestration-v2/ChatReplay") {}

const make = Effect.gen(function* () {
  const store = yield* ProjectionStoreV2;
  return ChatReplay.of({
    preview: Effect.fn("ChatReplay.preview")(
      function* (input) {
        const { thread, runs } = yield* store.getThreadRecords(input.threadId, ["runs"]);
        const source = yield* readChatReplaySource(store, thread, runs);
        return chatReplayPreview({
          ...source,
          runs,
          delegated: isDelegatedAppThread(thread),
        });
      },
      Effect.mapError(
        (cause) => new ThreadInsightsError({ message: "Chat replay is unavailable.", cause }),
      ),
    ),
  });
});

export const layer = Layer.effect(ChatReplay, make);
