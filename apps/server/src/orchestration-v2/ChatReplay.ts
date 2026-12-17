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
import { ProjectionStoreV2, type ProjectionStoreV2Shape } from "./ProjectionStore.ts";

/** Reads the thread's newest messages for a replay, oldest first. */
export const readChatReplayWindow = (
  store: Pick<ProjectionStoreV2Shape, "getTimelinePage">,
  threadId: OrchestrationV2ThreadProjection["thread"]["id"],
) =>
  store.getTimelinePage(threadId, {
    view: "messages",
    beforePosition: Number.POSITIVE_INFINITY,
    limit: CHAT_REPLAY_READ_LIMIT,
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
        const page = yield* readChatReplayWindow(store, input.threadId);
        return chatReplayPreview({
          rows: page.items,
          hasEarlier: page.hasEarlier,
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
