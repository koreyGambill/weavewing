import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2TurnItem,
  ThreadId,
} from "@weave/contracts";
import { EventId, NonNegativeInt, ProjectId, ProviderInstanceId } from "@weave/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as References from "effect/References";
import * as SqlClient from "effect/sql/SqlClient";

import { readChatReplaySource } from "../../apps/server/src/orchestration-v2/ChatReplay.ts";
import * as ProjectionStore from "../../apps/server/src/orchestration-v2/ProjectionStore.ts";
import * as SqlitePersistence from "../../apps/server/src/persistence/Sqlite.ts";

const layer = ProjectionStore.layer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory));

/** A thread's chat as this checkout's server reads it for a replay, from a real database. */
export const chatReplaySource = Effect.fn("chatReplaySource")(
  function* (input: {
    readonly threadId: ThreadId;
    readonly runs: Parameters<typeof readChatReplaySource>[2];
    readonly items: ReadonlyArray<OrchestrationV2TurnItem>;
    readonly at: DateTime.Utc;
  }) {
    const { threadId, at } = input;
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const sql = yield* SqlClient.SqlClient;
    const providerInstanceId = ProviderInstanceId.make("claude");
    const modelSelection = { instanceId: providerInstanceId, model: "claude-opus-5-6" };
    yield* store.apply({
      id: EventId.make("event:chat-replay:thread"),
      type: "thread.created",
      threadId,
      occurredAt: at,
      payload: {
        createdBy: "user",
        creationSource: "web",
        id: threadId,
        projectId: ProjectId.make("project:chat-replay"),
        title: "Chat replay",
        providerInstanceId,
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        activeProviderThreadId: null,
        lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
        forkedFrom: null,
        createdAt: at,
        updatedAt: at,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        lastVisitedAt: null,
        deletedAt: null,
      },
    } satisfies OrchestrationV2DomainEvent);
    yield* sql.withTransaction(
      Effect.forEach(
        input.items,
        (item, index) =>
          store.apply({
            id: EventId.make(`event:chat-replay:${index}`),
            type: "turn-item.updated",
            threadId,
            runId: item.runId ?? undefined,
            occurredAt: at,
            payload: { ...item, ordinal: NonNegativeInt.make(index) },
          }),
        { discard: true },
      ),
    );
    const { thread } = yield* store.getThreadRecords(threadId, ["runs"]);
    return yield* readChatReplaySource(store, thread, input.runs);
  },
  Effect.provide(layer),
  Effect.scoped,
  Effect.provideService(References.MinimumLogLevel, "Error"),
);
