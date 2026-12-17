import { assert, it } from "@effect/vitest";
import {
  CommandId,
  CommentBaseId,
  CommentId,
  EventId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
} from "@weave/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { ClaudeProviderCapabilitiesV2 } from "../orchestration-v2/Adapters/ClaudeAdapterV2.ts";
import * as EffectOutbox from "../orchestration-v2/EffectOutbox.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "../orchestration-v2/testkit/ProviderReplayHarness.ts";
import * as ReviewGuides from "../persistence/PullRequestReviewGuides.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";

const instanceId = ProviderInstanceId.make("claude");
const modelSelection = { instanceId, model: "owner-model" };
const database = SqlitePersistence.layerMemory;
const layer = Layer.merge(
  ProviderReplayHarness.layerWithRegistry(
    { name: "comment-rebuild" },
    ProviderAdapterRegistry.layerFromAdapters([
      {
        instanceId,
        driver: ProviderDriverKind.make("claudeAgent"),
        getCapabilities: () => Effect.succeed(ClaudeProviderCapabilitiesV2),
        planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
        openSession: () => Effect.die("The rebuild must not open an agent turn."),
      },
    ]),
    { databaseLayer: database, runEffectWorker: false },
  ),
  ReviewGuides.layer.pipe(Layer.provide(database)),
);

it.effect("keeps a stale guide rebuild retryable and persists the Retry effect", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const sink = yield* EventSink.EventSinkV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const guides = yield* ReviewGuides.PullRequestReviewGuideRepository;
    const outbox = yield* EffectOutbox.EffectOutboxV2;
    const threadId = ThreadId.make("rebuild-owner");
    const baseId = CommentBaseId.make("B1");
    const key = { host: "github.com", repository: "example/repo", number: 5 };
    const commentId = CommentId.make("C1");
    const now = yield* DateTime.now;
    const at = DateTime.formatIso(now);

    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("rebuild-create-owner"),
      threadId,
      projectId: ProjectId.make("rebuild-project"),
      title: "Rebuild owner",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    yield* sink.write({
      events: [
        {
          id: EventId.make("rebuild-b1-started"),
          threadId,
          occurredAt: now,
          type: "comment-base.updated",
          payload: {
            id: baseId,
            threadId,
            status: "rebuilding",
            absorbing: [{ commentId, through: 0 }],
            digest: "",
            attempts: 1,
            createdAt: at,
            updatedAt: at,
          },
        },
      ],
    });
    const expected = { headSha: "head-before", generatedAt: at, modelSelection, stops: [] };
    yield* guides.put(key, expected);
    const newer = { ...expected, headSha: "head-after" };
    yield* guides.put(key, newer);
    const revised = {
      ...expected,
      revisions: [{ revisedAt: at, threadId, comments: [commentId] }],
    };
    const firstGuideKey = { ...key, number: 4 };
    yield* guides.put(firstGuideKey, expected);
    const completion = {
      type: "comment-base.rebuild.complete",
      commandId: CommandId.make("rebuild-complete-stale"),
      threadId,
      baseId,
      attempt: 1,
      absorbed: [commentId],
      digest: "C1 established a fact.",
      guideRevisions: [
        { ...firstGuideKey, expected, revised },
        { ...key, expected, revised },
      ],
    } as const;
    yield* orchestrator.dispatch(completion).pipe(Effect.flip);
    assert.deepEqual(Option.getOrThrow(yield* guides.get(key)), newer);
    assert.deepEqual(Option.getOrThrow(yield* guides.get(firstGuideKey)), expected);
    assert.equal((yield* projections.getThreadComments(threadId)).bases?.[0]?.status, "rebuilding");

    yield* orchestrator.dispatch({
      type: "comment-base.rebuild.settle",
      commandId: CommandId.make("rebuild-settle"),
      threadId,
      baseId,
      attempt: 1,
      reason: "The guide changed.",
    });
    const commandId = CommandId.make("rebuild-retry");
    yield* orchestrator.dispatch({ type: "comment-base.rebuild.retry", commandId, threadId });
    assert.deepEqual(
      (yield* outbox.listByCommandId(commandId)).map(({ request, status }) => ({
        request,
        status,
      })),
      [{ request: { type: "comment-base.rebuild" }, status: "pending" }],
    );
  }).pipe(Effect.provide(layer)),
);
