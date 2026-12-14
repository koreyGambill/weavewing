import { expect, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { ThreadId, type OrchestrationV2ServerCommand } from "@weave/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as SqlClient from "effect/sql/SqlClient";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as ThreadRecord from "../threadRecord/ThreadRecord.ts";
import * as Decisions from "./Decisions.ts";
import * as PendingDecisionCounts from "./PendingDecisionCounts.ts";

const harness = Effect.fn("test.pendingDecisionCountsHarness")(function* () {
  const synced = yield* Queue.unbounded<{ threadId: ThreadId; count: number }>();
  const orchestrator = Layer.mock(Orchestrator.OrchestratorV2)({
    dispatch: (command: OrchestrationV2ServerCommand) =>
      Effect.sync(() => {
        if (command.type === "thread.pending-decisions.sync") {
          Queue.offerUnsafe(synced, { threadId: command.threadId, count: command.count });
        }
        return { sequence: 1, storedEvents: [] };
      }),
  });
  const context = yield* Layer.build(
    PendingDecisionCounts.layer.pipe(
      Layer.provideMerge(Decisions.layer),
      Layer.provideMerge(ThreadRecord.layer),
      Layer.provideMerge(Sqlite.layerMemory),
      Layer.provide(Layer.merge(orchestrator, NodeCrypto.layer)),
    ),
  );
  const sql = Context.get(context, SqlClient.SqlClient);
  const createThread = Effect.fn("test.createThread")(function* (
    threadId: ThreadId,
    payload: object = {},
  ) {
    const now = DateTime.formatIso(yield* DateTime.now);
    yield* sql`
      INSERT INTO orchestration_v2_projection_threads
        (thread_id, project_id, title, default_provider, provider_instance_id,
          runtime_mode, interaction_mode, created_at, updated_at, payload_json)
      VALUES (${threadId}, 'project', 'Thread', 'codex', 'codex', 'auto', 'default', ${now}, ${now}, ${JSON.stringify(payload)})
    `;
  });
  return {
    service: Context.get(context, PendingDecisionCounts.PendingDecisionCounts),
    decisions: Context.get(context, Decisions.Decisions),
    createThread,
    synced,
  };
});

const propose = (threadId: ThreadId, text: string) => ({
  threadId,
  text,
  expiry: { kind: "replaced" as const },
});

it.effect("mirrors a thread's awaiting decisions after each proposal and confirmation", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("pending-decisions-live");
    const h = yield* harness();
    yield* h.createThread(threadId);
    yield* h.service.follow.pipe(Effect.forkScoped({ startImmediately: true }));

    const first = yield* h.decisions.create(propose(threadId, "Deploys go through staging."));
    expect(yield* Queue.take(h.synced)).toEqual({ threadId, count: 1 });
    const second = yield* h.decisions.create(propose(threadId, "Benchmarks run nightly."));
    expect(yield* Queue.take(h.synced)).toEqual({ threadId, count: 2 });
    yield* h.decisions.confirm({ id: first.id });
    expect(yield* Queue.take(h.synced)).toEqual({ threadId, count: 1 });
    yield* h.decisions.discard({ id: second.id });
    expect(yield* Queue.take(h.synced)).toEqual({ threadId, count: 0 });
  }).pipe(Effect.scoped),
);

it.effect("corrects every thread with an awaiting decision or a stale count at startup", () =>
  Effect.gen(function* () {
    const proposed = ThreadId.make("pending-decisions-proposed");
    const stale = ThreadId.make("pending-decisions-stale");
    const settled = ThreadId.make("pending-decisions-settled");
    const h = yield* harness();
    yield* h.createThread(proposed);
    yield* h.createThread(stale, { pendingDecisionCount: 2 });
    yield* h.createThread(settled);
    yield* h.decisions.create(propose(proposed, "Deploys go through staging."));
    const done = yield* h.decisions.create(propose(settled, "Benchmarks run nightly."));
    yield* h.decisions.confirm({ id: done.id });

    expect(yield* h.service.reconcile).toBe(2);
    const syncs = [yield* Queue.take(h.synced), yield* Queue.take(h.synced)];
    expect(syncs).toEqual(
      expect.arrayContaining([
        { threadId: proposed, count: 1 },
        { threadId: stale, count: 0 },
      ]),
    );
  }).pipe(Effect.scoped),
);
