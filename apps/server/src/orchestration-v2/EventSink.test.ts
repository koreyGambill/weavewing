import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type OrchestrationV2AppThread,
} from "@weave/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";

import * as Sqlite from "../persistence/Sqlite.ts";
import * as EventSink from "./EventSink.ts";
import * as EventStore from "./EventStore.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

const layer = EventSink.layer.pipe(
  Layer.provideMerge(Layer.merge(EventStore.layer, ProjectionStore.layer)),
  Layer.provide(Sqlite.layerMemory),
);

function createdThread(threadId: ThreadId, now: DateTime.Utc) {
  const providerInstanceId = ProviderInstanceId.make("codex");
  const thread: OrchestrationV2AppThread = {
    id: threadId,
    projectId: ProjectId.make("project"),
    title: "Source",
    createdBy: "user",
    creationSource: "web",
    providerInstanceId,
    modelSelection: { instanceId: providerInstanceId, model: "gpt-5" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
    forkedFrom: null,
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    deletedAt: null,
    settledOverride: null,
    settledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    lastVisitedAt: null,
  };
  return {
    id: EventId.make(`created:${threadId}`),
    type: "thread.created" as const,
    threadId,
    occurredAt: now,
    payload: thread,
  };
}

it.effect("reserves attachment owner names when two new threads commit concurrently", () =>
  Effect.gen(function* () {
    const sink = yield* EventSink.EventSinkV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const now = yield* DateTime.now;
    const owner = ThreadId.make(`example-${"ordinary-".repeat(9)}owner`);
    const alias = ThreadId.make(owner.toUpperCase());
    const results = yield* Effect.forEach(
      [owner, alias],
      (threadId) =>
        sink
          .commitCommand({
            commandId: CommandId.make(`create:${threadId}`),
            commandType: "thread.create",
            threadId,
            acceptedAt: now,
            events: [createdThread(threadId, now)],
            effects: [],
          })
          .pipe(Effect.result),
      { concurrency: "unbounded" },
    );
    assert.lengthOf(results.filter(Result.isSuccess), 1);
    const rejection = results.find(Result.isFailure)?.failure;
    assert.instanceOf(rejection, EventSink.EventSinkThreadIdConflictError);
    const accepted = results.find(Result.isSuccess)!.success.receipt.threadId;
    assert.isNull(yield* projections.getThreadShell(accepted === owner ? alias : owner));
    assert.equal((yield* projections.getThread(accepted)).id, accepted);
  }).pipe(Effect.provide(layer)),
);

it.effect("the historical import keeps both preexisting thread IDs readable", () =>
  Effect.gen(function* () {
    const sink = yield* EventSink.EventSinkV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const now = yield* DateTime.now;
    const original = createdThread(ThreadId.make("legacy-thread"), now);
    const other = createdThread(ThreadId.make("Legacy-Thread"), now);
    yield* sink.write({ events: [original] });
    yield* sink.write({ events: [other], preserveLegacyThreadIds: true });
    assert.equal((yield* projections.getThread(original.threadId)).id, original.threadId);
    assert.equal((yield* projections.getThread(other.threadId)).id, other.threadId);
  }).pipe(Effect.provide(layer)),
);

it.effect("rejects a planned fork whose source was deleted before it committed", () =>
  Effect.gen(function* () {
    const sink = yield* EventSink.EventSinkV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const now = yield* DateTime.now;
    const sourceId = ThreadId.make("fork-source");
    const targetId = ThreadId.make("fork-target");
    const created = createdThread(sourceId, now);
    const source = created.payload;
    yield* sink.write({ events: [created] });
    const plannedFork = {
      commandId: CommandId.make("fork"),
      commandType: "thread.fork",
      threadId: targetId,
      acceptedAt: now,
      effects: [],
      events: [
        {
          id: EventId.make("fork-created"),
          type: "thread.created" as const,
          threadId: targetId,
          occurredAt: now,
          payload: {
            ...source,
            id: targetId,
            forkedFrom: { type: "run" as const, threadId: sourceId, runId: RunId.make("run") },
          },
        },
      ],
    };
    yield* sink.write({
      events: [
        {
          id: EventId.make("source-deleted"),
          type: "thread.deleted",
          threadId: sourceId,
          occurredAt: now,
          payload: { ...source, deletedAt: now },
        },
      ],
    });
    const rejected = yield* sink.commitCommand(plannedFork);
    assert.equal(rejected.receipt.status, "rejected");
    assert.isFalse(rejected.committed);
    const replayed = yield* sink.commitCommand(plannedFork);
    assert.deepEqual(replayed.receipt, rejected.receipt);
    assert.isFalse(replayed.committed);
    const missing = yield* projections.getThread(targetId).pipe(Effect.flip);
    assert.instanceOf(missing, ProjectionStore.ProjectionStoreThreadNotFoundError);
  }).pipe(Effect.provide(layer)),
);
