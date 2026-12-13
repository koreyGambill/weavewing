import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  ChatAttachmentId,
  CommandId,
  EventId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  TurnItemId,
} from "@weave/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as FileSystem from "effect/FileSystem";
import * as SqlClient from "effect/sql/SqlClient";

import { createPendingAttachmentId, sweepStalePendingAttachments } from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as EventSink from "./EventSink.ts";
import * as EventStore from "./EventStore.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import {
  cancelPendingProviderSwitch,
  claimPendingProviderSwitch,
  fingerprintProviderSwitchDraft,
  finishPendingProviderSwitch,
  readPendingProviderSwitch,
  reviseUnsupportedProviderSwitch,
  savePendingProviderSwitch,
} from "./PendingProviderSwitch.ts";

const draftServices = ServerConfig.layerTest(process.cwd(), {
  prefix: "weave-pending-switch-",
}).pipe(Layer.provideMerge(NodeServices.layer), Layer.merge(NodeCrypto.layer));
const memoryServices = Layer.merge(
  ProjectionStore.layer.pipe(Layer.provideMerge(Sqlite.layerMemory)),
  draftServices,
);

const threadId = ThreadId.make("thread:pending-switch");
const draft = {
  text: "Continue from the previous model",
  attachments: [
    {
      type: "file",
      id: ChatAttachmentId.make("stored-file"),
      name: "notes.txt",
      mimeType: "text/plain",
      sizeBytes: 14,
    },
  ],
  target: { instanceId: ProviderInstanceId.make("codex"), model: "target-model" },
  carry: { mode: "whole" },
} as const;

const nativeProposal = {
  route: "native",
  carriedItemIds: [TurnItemId.make("item:request"), TurnItemId.make("item:tool-output")],
  payloadDigest: "digest:native",
  carry: { mode: "whole", coveredItems: 2 },
  historyBudgetTokens: 150_000,
  inlineLimitApplied: false,
  coverage: {
    carriedMessages: 1,
    carriedToolItems: 1,
    omittedMessages: 0,
    omittedToolItems: 0,
    unavailableItems: 0,
  },
} as const;

const now = DateTime.makeUnsafe("2026-12-12T12:00:00Z");
const sourceProvider = ProviderInstanceId.make("claude");
const thread = {
  id: threadId,
  projectId: ProjectId.make("project:switch"),
  title: "Switch",
  createdBy: "user",
  creationSource: "web",
  providerInstanceId: sourceProvider,
  modelSelection: { instanceId: sourceProvider, model: "source-model" },
  runtimeMode: "approval-required",
  interactionMode: "default",
  branch: null,
  worktreePath: null,
  activeProviderThreadId: null,
  lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
  forkedFrom: null,
  createdAt: now,
  updatedAt: now,
  archivedAt: null,
  settledOverride: null,
  settledAt: null,
  lastVisitedAt: null,
  deletedAt: null,
} as const;

const seedThread = (id = threadId) =>
  Effect.gen(function* () {
    const store = yield* ProjectionStore.ProjectionStoreV2;
    yield* store.apply({
      id: EventId.make(`event:pending-switch:create:${id}`),
      type: "thread.created",
      threadId: id,
      occurredAt: now,
      payload: { ...thread, id, lineage: { ...thread.lineage, rootThreadId: id } },
    });
  });

it.effect("preserves a draft-bound proposal across restart and reserves it at most once", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const directory = yield* fs.makeTempDirectoryScoped();
    const database = () =>
      ProjectionStore.layer.pipe(
        Layer.provideMerge(Sqlite.layerFromPath(`${directory}/state.sqlite`)),
      );
    const original = {
      planId: "preview-one",
      threadId,
      draftFingerprint: yield* fingerprintProviderSwitchDraft(draft),
      historyRevision: "history:1",
      proposal: nativeProposal,
    };

    yield* Effect.gen(function* () {
      yield* seedThread();
      assert.isTrue(yield* savePendingProviderSwitch(original));
    }).pipe(Effect.provide(database()));

    yield* Effect.gen(function* () {
      assert.deepEqual(yield* readPendingProviderSwitch(threadId), {
        ...original,
        status: "awaiting_consent",
      });
      for (const changed of [
        { ...draft, text: "Edited text" },
        { ...draft, target: { ...draft.target, model: "other-model" } },
        { ...draft, attachments: [] },
        { ...draft, carry: { mode: "summary" } },
      ] as const) {
        assert.isFalse(yield* claimPendingProviderSwitch({ ...original, draft: changed }));
      }
      assert.isFalse(
        yield* claimPendingProviderSwitch({ ...original, draft, historyRevision: "history:2" }),
      );
      const claims = yield* Effect.all(
        [
          claimPendingProviderSwitch({ ...original, draft }),
          claimPendingProviderSwitch({ ...original, draft }),
        ],
        { concurrency: "unbounded" },
      );
      assert.sameMembers(claims, [true, false]);
    }).pipe(Effect.provide(database()));

    yield* Effect.gen(function* () {
      assert.equal((yield* readPendingProviderSwitch(threadId))?.status, "sending");
      assert.isFalse(yield* claimPendingProviderSwitch({ ...original, draft }));
      assert.isFalse(yield* savePendingProviderSwitch({ ...original, planId: "new-preview" }));
      assert.isFalse(yield* cancelPendingProviderSwitch(original));

      const revised = {
        ...original,
        planId: "preview-inline",
        proposal: {
          ...nativeProposal,
          route: "inline" as const,
          carriedItemIds: nativeProposal.carriedItemIds.slice(0, 1),
          inlineLimitApplied: true,
          coverage: { ...nativeProposal.coverage, carriedToolItems: 0, omittedToolItems: 1 },
        },
      };
      assert.isTrue(yield* reviseUnsupportedProviderSwitch(original, revised));
      assert.isFalse(yield* claimPendingProviderSwitch({ ...original, draft }));
      assert.isTrue(yield* cancelPendingProviderSwitch(revised));
      assert.isNull(yield* readPendingProviderSwitch(threadId));
    }).pipe(Effect.provide(database()));
  }).pipe(Effect.provide(draftServices)),
);

it.effect("retires only the exact settled sending reservation", () =>
  Effect.gen(function* () {
    const otherThreadId = ThreadId.make("thread:other-pending-switch");
    yield* seedThread();
    yield* seedThread(otherThreadId);
    const plan = {
      threadId,
      planId: "settled-preview",
      draftFingerprint: yield* fingerprintProviderSwitchDraft(draft),
      historyRevision: "history",
      proposal: nativeProposal,
    };
    const completed = { ...plan, outcome: "completed" } as const;
    const otherPlan = { ...plan, threadId: otherThreadId };
    assert.isTrue(yield* savePendingProviderSwitch(plan));
    assert.isTrue(yield* savePendingProviderSwitch(otherPlan));
    assert.isFalse(yield* finishPendingProviderSwitch(completed));
    assert.isTrue(yield* claimPendingProviderSwitch({ ...plan, draft }));
    assert.isTrue(yield* claimPendingProviderSwitch({ ...otherPlan, draft }));

    assert.isTrue(yield* finishPendingProviderSwitch(completed));
    assert.isFalse(yield* finishPendingProviderSwitch(completed));
    assert.isFalse(yield* claimPendingProviderSwitch({ ...plan, draft }));
    assert.equal((yield* readPendingProviderSwitch(otherThreadId))?.status, "sending");

    const freshPlan = { ...plan, planId: "fresh-preview" };
    assert.isTrue(yield* savePendingProviderSwitch(freshPlan));
    assert.isFalse(yield* finishPendingProviderSwitch(completed));
    assert.isTrue(yield* claimPendingProviderSwitch({ ...freshPlan, draft }));
    assert.isFalse(yield* finishPendingProviderSwitch(completed));
    assert.equal((yield* readPendingProviderSwitch(threadId))?.planId, freshPlan.planId);
    assert.isTrue(
      yield* finishPendingProviderSwitch({ ...freshPlan, outcome: "definitively_abandoned" }),
    );
    assert.isNull(yield* readPendingProviderSwitch(threadId));
    assert.isFalse(yield* claimPendingProviderSwitch({ ...freshPlan, draft }));
  }).pipe(Effect.provide(memoryServices)),
);

it.effect("commits switch adoption and retires its exact reservation together", () =>
  Effect.gen(function* () {
    const sink = yield* EventSink.EventSinkV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    yield* seedThread();
    const plan = {
      threadId,
      planId: "approved-native",
      draftFingerprint: yield* fingerprintProviderSwitchDraft(draft),
      historyRevision: "history",
      proposal: nativeProposal,
    };
    assert.isTrue(yield* savePendingProviderSwitch(plan));
    const adoption = {
      threadId,
      commandId: CommandId.make("send-approved-native"),
      commandType: "message.dispatch",
      acceptedAt: now,
      effects: [],
      events: [
        {
          id: EventId.make("adopt-destination"),
          type: "thread.provider-switched" as const,
          threadId,
          occurredAt: now,
          payload: {
            ...thread,
            providerInstanceId: draft.target.instanceId,
            modelSelection: draft.target,
          },
        },
      ],
      pendingProviderSwitchPlanId: plan.planId,
    };
    assert.instanceOf(
      yield* sink.commitCommand(adoption).pipe(Effect.flip),
      EventSink.EventSinkProviderSwitchStaleError,
    );
    assert.equal((yield* projections.getThread(threadId)).providerInstanceId, sourceProvider);
    assert.isTrue(yield* claimPendingProviderSwitch({ ...plan, draft }));
    assert.isTrue(
      Result.isFailure(
        yield* sink
          .commitCommand({ ...adoption, pendingProviderSwitchPlanId: "stale-plan" })
          .pipe(Effect.result),
      ),
    );
    assert.equal((yield* projections.getThread(threadId)).providerInstanceId, sourceProvider);
    assert.equal((yield* readPendingProviderSwitch(threadId))?.status, "sending");

    const accepted = yield* sink.commitCommand(adoption);
    assert.isTrue(accepted.committed);
    assert.isNull(yield* readPendingProviderSwitch(threadId));
    assert.equal(
      (yield* projections.getThread(threadId)).providerInstanceId,
      draft.target.instanceId,
    );

    const next = { ...plan, planId: "next-switch" };
    assert.isTrue(yield* savePendingProviderSwitch(next));
    const replayed = yield* sink.commitCommand(adoption);
    assert.isFalse(replayed.committed);
    assert.deepEqual(replayed.receipt, accepted.receipt);
    assert.equal((yield* readPendingProviderSwitch(threadId))?.planId, next.planId);
  }).pipe(
    Effect.provide(
      EventSink.layer.pipe(
        Layer.provideMerge(Layer.merge(EventStore.layer, ProjectionStore.layer)),
        Layer.provideMerge(Sqlite.layerMemory),
        Layer.merge(draftServices),
      ),
    ),
  ),
);

it.effect("rejects an existing plan when its thread is deleted", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* seedThread();
    const plan = {
      threadId,
      planId: "preview-deleted",
      draftFingerprint: "draft",
      historyRevision: "history",
      proposal: nativeProposal,
    };
    assert.isTrue(yield* savePendingProviderSwitch(plan));
    const store = yield* ProjectionStore.ProjectionStoreV2;
    yield* store.apply({
      id: EventId.make("event:pending-switch:delete"),
      type: "thread.deleted",
      threadId,
      occurredAt: now,
      payload: { ...thread, deletedAt: now },
    });
    const remaining = yield* sql`SELECT thread_id FROM pending_provider_switches`;
    assert.isEmpty(remaining);
    assert.isNull(yield* readPendingProviderSwitch(threadId));
    assert.isFalse(yield* claimPendingProviderSwitch({ ...plan, draft }));
    assert.isFalse(yield* savePendingProviderSwitch({ ...plan, planId: "after-deletion" }));
  }).pipe(Effect.provide(memoryServices)),
);

it.effect(
  "invalidates consent when an upload expires and leaves the rest of the draft intact",
  () =>
    Effect.gen(function* () {
      yield* seedThread();
      const { attachmentsDir } = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const stage = (name: string) =>
        Effect.gen(function* () {
          const id = ChatAttachmentId.make(createPendingAttachmentId("txt"));
          yield* fs.writeFileString(`${attachmentsDir}/${id}.txt`, "notes");
          return { id, name, type: "file" as const, mimeType: "text/plain", sizeBytes: 5 };
        });
      const keep = yield* stage("keep.txt");
      const expired = yield* stage("expired.txt");
      const approvedDraft = { ...draft, attachments: [keep, expired] };
      const plan = {
        threadId,
        planId: "preview-still-has-files",
        draftFingerprint: yield* fingerprintProviderSwitchDraft(approvedDraft),
        historyRevision: "history",
        proposal: nativeProposal,
      };
      assert.isTrue(yield* savePendingProviderSwitch(plan));

      const nowMs = DateTime.toEpochMillis(now);
      yield* fs.utimes(`${attachmentsDir}/${keep.id}.txt`, nowMs / 1_000, nowMs / 1_000);
      const oldSeconds = nowMs / 1_000 - 25 * 60 * 60;
      yield* fs.utimes(`${attachmentsDir}/${expired.id}.txt`, oldSeconds, oldSeconds);
      assert.equal(sweepStalePendingAttachments({ attachmentsDir, nowMs }).deleted, 1);

      const outcome = yield* claimPendingProviderSwitch({ ...plan, draft: approvedDraft }).pipe(
        Effect.result,
      );
      assert.isTrue(Result.isFailure(outcome));
      if (Result.isFailure(outcome) && outcome.failure._tag === "AttachmentClaimError") {
        assert.deepEqual(outcome.failure.missingAttachments, [
          { id: expired.id, name: expired.name },
        ]);
      } else {
        assert.fail("Expected the expired upload to be identified");
      }
      assert.isNull(yield* readPendingProviderSwitch(threadId));
      assert.isFalse(yield* claimPendingProviderSwitch({ ...plan, draft: approvedDraft }));
      assert.equal(approvedDraft.text, draft.text);
      assert.deepEqual(yield* fs.readDirectory(attachmentsDir), [`${keep.id}.txt`]);
    }).pipe(Effect.provide(memoryServices)),
);
