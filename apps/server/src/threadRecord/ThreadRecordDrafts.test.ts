import { expect, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import {
  ThreadId,
  type OrchestrationV2ServerCommand,
  type ThreadRecordDraft,
} from "@weave/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as SqlClient from "effect/sql/SqlClient";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as ThreadRecord from "./ThreadRecord.ts";
import * as ThreadRecordDrafts from "./ThreadRecordDrafts.ts";

const proposal: ThreadRecordDraft = {
  kind: "decision",
  label: "Database",
  appliesTo: "The storage layer",
  text: "Use SQLite.",
};

const harness = Effect.fn("test.threadRecordDraftsHarness")(function* () {
  const synced = yield* Queue.unbounded<{ threadId: ThreadId; count: number }>();
  const orchestrator = Layer.mock(Orchestrator.OrchestratorV2)({
    dispatch: (command: OrchestrationV2ServerCommand) =>
      Effect.sync(() => {
        if (command.type === "thread.record-drafts.sync") {
          Queue.offerUnsafe(synced, { threadId: command.threadId, count: command.count });
        }
        return { sequence: 1, storedEvents: [] };
      }),
  });
  const records = ThreadRecord.layer.pipe(Layer.provideMerge(Sqlite.layerMemory));
  const context = yield* Layer.build(
    ThreadRecordDrafts.layer.pipe(
      Layer.provideMerge(records),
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
    service: Context.get(context, ThreadRecordDrafts.ThreadRecordDrafts),
    record: Context.get(context, ThreadRecord.ThreadRecord),
    createThread,
    synced,
  };
});

it.effect("mirrors a thread's proposal count after each record change", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("record-drafts-live");
    const h = yield* harness();
    yield* h.createThread(threadId);
    yield* h.service.follow.pipe(Effect.forkScoped({ startImmediately: true }));

    const first = yield* h.record.add({ threadId, entry: proposal }, "agent");
    expect(yield* Queue.take(h.synced)).toEqual({ threadId, count: 1 });
    yield* h.record.add({ threadId, entry: { ...proposal, label: "Cache" } }, "agent");
    expect(yield* Queue.take(h.synced)).toEqual({ threadId, count: 2 });
    // The user confirming a proposal makes it an active entry, so one proposal remains.
    yield* h.record.revise(
      { threadId, id: first.id, expectedRevision: first.revision, entry: proposal },
      "user",
    );
    expect(yield* Queue.take(h.synced)).toEqual({ threadId, count: 1 });
  }).pipe(Effect.scoped),
);

it.effect("corrects every thread with a proposal or a stale mirrored count at startup", () =>
  Effect.gen(function* () {
    const proposed = ThreadId.make("record-drafts-proposed");
    const stale = ThreadId.make("record-drafts-stale");
    const quiet = ThreadId.make("record-drafts-quiet");
    const h = yield* harness();
    yield* h.createThread(proposed);
    yield* h.createThread(stale, { recordDraftCount: 3 });
    yield* h.createThread(quiet);
    yield* h.record.add({ threadId: proposed, entry: proposal }, "agent");
    yield* h.record.add({ threadId: quiet, entry: proposal }, "user");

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
