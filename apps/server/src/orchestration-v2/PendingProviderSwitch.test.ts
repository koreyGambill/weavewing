import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  ChatAttachmentId,
  EventId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  TurnItemId,
} from "@weave/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as FileSystem from "effect/FileSystem";
import * as SqlClient from "effect/sql/SqlClient";

import * as Sqlite from "../persistence/Sqlite.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import {
  cancelPendingProviderSwitch,
  claimPendingProviderSwitch,
  fingerprintProviderSwitchDraft,
  readPendingProviderSwitch,
  reviseUnsupportedProviderSwitch,
  savePendingProviderSwitch,
} from "./PendingProviderSwitch.ts";

const threadId = ThreadId.make("thread:pending-switch");
const draft = {
  text: "Continue from the previous model",
  attachments: [
    {
      type: "file",
      id: ChatAttachmentId.make("pending-file"),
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

const seedThread = Effect.gen(function* () {
  const store = yield* ProjectionStore.ProjectionStoreV2;
  yield* store.apply({
    id: EventId.make("event:pending-switch:create"),
    type: "thread.created",
    threadId,
    occurredAt: now,
    payload: thread,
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
      yield* seedThread;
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
        const draftFingerprint = yield* fingerprintProviderSwitchDraft(changed);
        assert.isFalse(yield* claimPendingProviderSwitch({ ...original, draftFingerprint }));
      }
      assert.isFalse(
        yield* claimPendingProviderSwitch({ ...original, historyRevision: "history:2" }),
      );
      const claims = yield* Effect.all(
        [claimPendingProviderSwitch(original), claimPendingProviderSwitch(original)],
        { concurrency: "unbounded" },
      );
      assert.sameMembers(claims, [true, false]);
    }).pipe(Effect.provide(database()));

    yield* Effect.gen(function* () {
      assert.equal((yield* readPendingProviderSwitch(threadId))?.status, "sending");
      assert.isFalse(yield* claimPendingProviderSwitch(original));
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
      assert.isFalse(yield* claimPendingProviderSwitch(original));
      assert.isTrue(yield* cancelPendingProviderSwitch(revised));
      assert.isNull(yield* readPendingProviderSwitch(threadId));
    }).pipe(Effect.provide(database()));
  }).pipe(Effect.provide([NodeServices.layer, NodeCrypto.layer])),
);

it.effect("rejects an existing plan when its thread is deleted", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* seedThread;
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
    assert.isFalse(yield* claimPendingProviderSwitch(plan));
    assert.isFalse(yield* savePendingProviderSwitch({ ...plan, planId: "after-deletion" }));
  }).pipe(
    Effect.provide(ProjectionStore.layer.pipe(Layer.provideMerge(Sqlite.layerMemory))),
    Effect.provide(NodeServices.layer),
  ),
);
