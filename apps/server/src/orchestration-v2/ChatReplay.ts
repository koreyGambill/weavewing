import {
  isDelegatedAppThread,
  type OrchestrationV2ThreadProjection,
  ThreadInsightsError,
  type ThreadChatReplayGetInput,
  type ThreadChatReplayPreview,
} from "@weave/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import {
  CHAT_REPLAY_READ_LIMIT,
  CHAT_REPLAY_USER_READ_LIMIT,
  chatReplayPreview,
} from "./chatReplayDelivery.ts";
import { contextBoundaryOrdinal } from "./contextBoundary.ts";
import { ProjectionStoreV2, type ProjectionStoreV2Shape } from "./ProjectionStore.ts";

/**
 * The thread's newest messages and the user's own, oldest first, and the boundary before which none
 * belongs to the current conversation. Preview and delivery read both here so they agree on what is eligible.
 */
export const readChatReplaySource = Effect.fn("readChatReplaySource")(function* (
  store: Pick<ProjectionStoreV2Shape, "getNewestReplayRows" | "getMessagesById">,
  thread: Pick<OrchestrationV2ThreadProjection["thread"], "id" | "contextRewind">,
  runs: ReadonlyArray<
    Parameters<typeof contextBoundaryOrdinal>[0]["runs"][number] &
      Pick<OrchestrationV2ThreadProjection["runs"][number], "id">
  >,
) {
  const page = yield* store.getNewestReplayRows(
    thread.id,
    CHAT_REPLAY_READ_LIMIT,
    CHAT_REPLAY_USER_READ_LIMIT,
  );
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
  return {
    rows,
    hasEarlier: page.hasEarlier,
    hasEarlierFromUser: page.hasEarlierFromUser,
    fromRunOrdinal,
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
