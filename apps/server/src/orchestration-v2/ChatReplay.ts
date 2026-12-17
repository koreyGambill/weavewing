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
import { CHAT_REPLAY_READ_LIMIT, chatReplayPreview } from "./chatReplayDelivery.ts";
import { contextBoundaryOrdinal } from "./contextBoundary.ts";
import { ProjectionStoreV2, type ProjectionStoreV2Shape } from "./ProjectionStore.ts";

/**
 * The thread's newest messages, oldest first, and the boundary before which none belongs to the
 * current conversation. Preview and delivery read both here so they agree on what is eligible.
 */
export const readChatReplaySource = Effect.fn("readChatReplaySource")(function* (
  store: Pick<ProjectionStoreV2Shape, "getTimelinePage" | "getMessagesById">,
  thread: Pick<OrchestrationV2ThreadProjection["thread"], "id" | "contextRewind">,
  runs: Parameters<typeof contextBoundaryOrdinal>[0]["runs"],
) {
  const page = yield* store.getTimelinePage(thread.id, {
    view: "messages",
    beforePosition: Number.POSITIVE_INFINITY,
    limit: CHAT_REPLAY_READ_LIMIT,
  });
  const fresh = runs.filter((run) => run.freshContext === true).map((run) => run.userMessageId);
  const prompts = fresh.length === 0 ? new Map() : yield* store.getMessagesById(thread.id, fresh);
  const fromRunOrdinal = contextBoundaryOrdinal({
    thread,
    runs,
    isScheduledFreshRun: (run) =>
      run.freshContext === true && prompts.get(run.userMessageId)?.scheduledTaskId !== undefined,
  });
  return { rows: page.items, hasEarlier: page.hasEarlier, fromRunOrdinal };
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
