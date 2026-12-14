import {
  ChatAttachment,
  ModelSelection,
  NonNegativeInt,
  OrchestrationMessageContext,
  OrchestrationV2ContextCarry,
  OrchestrationV2HandoffCarry,
  RunId,
  RuntimeMode,
  ThreadId,
  TurnItemId,
} from "@weave/contracts";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { validateDraftUploads } from "./AttachmentClaims.ts";

const proposalSchema = Schema.fromJsonString(
  Schema.Struct({
    route: Schema.Literals(["native", "inline"]),
    carriedItemIds: Schema.Array(TurnItemId),
    /** Digest of the exact payload the user approved, bound to the plan, thread and target. */
    payloadDigest: Schema.String,
    carry: OrchestrationV2HandoffCarry,
    historyBudgetTokens: NonNegativeInt,
    inlineLimitApplied: Schema.Boolean,
    coverage: Schema.Struct({
      carriedMessages: NonNegativeInt,
      carriedToolItems: NonNegativeInt,
      omittedMessages: NonNegativeInt,
      omittedToolItems: NonNegativeInt,
      unavailableItems: NonNegativeInt,
    }),
  }),
);
const encodeProposal = Schema.encodeEffect(proposalSchema);
const decodeProposal = Schema.decodeUnknownEffect(proposalSchema);

const draftSchema = Schema.fromJsonString(
  Schema.Struct({
    text: Schema.String,
    attachments: Schema.Array(ChatAttachment),
    context: Schema.optional(OrchestrationMessageContext),
    target: ModelSelection,
    /** As sent: an omitted carry resolves differently from an explicit one. */
    carry: Schema.optional(OrchestrationV2ContextCarry),
    carryExplicit: Schema.optional(Schema.Boolean),
    runtimeMode: Schema.optional(RuntimeMode),
    /** The stopped run a Resume continues, so its approval sends nothing else. */
    continuesRunId: Schema.optional(RunId),
  }),
);
const encodeDraft = Schema.encodeEffect(draftSchema);

export const fingerprintProviderSwitchDraft = Effect.fn("PendingProviderSwitch.fingerprintDraft")(
  function* (draft: typeof draftSchema.Type) {
    const digest = yield* Digest.Digest;
    const encoded = yield* encodeDraft(draft);
    return Hex.encode(yield* digest.digest(Digest.sha256, new TextEncoder().encode(encoded)));
  },
);

interface SwitchIdentity {
  readonly threadId: ThreadId;
  readonly planId: string;
}

interface SwitchBinding extends SwitchIdentity {
  readonly draftFingerprint: string;
  readonly historyRevision: string;
}

interface SwitchPlan extends SwitchBinding {
  readonly proposal: typeof proposalSchema.Type;
}

interface StoredSwitch {
  readonly plan_id: string;
  readonly draft_fingerprint: string;
  readonly history_revision: string;
  readonly proposal_json: string;
  readonly status: "awaiting_consent" | "sending";
}

export const readPendingProviderSwitch = Effect.fn("PendingProviderSwitch.read")(function* (
  threadId: ThreadId,
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<StoredSwitch>`
    SELECT pending.*
    FROM pending_provider_switches AS pending
    JOIN orchestration_v2_projection_threads AS thread USING (thread_id)
    WHERE pending.thread_id = ${threadId} AND thread.deleted_at IS NULL
  `;
  if (row === undefined) return null;
  return {
    threadId,
    planId: row.plan_id,
    draftFingerprint: row.draft_fingerprint,
    historyRevision: row.history_revision,
    proposal: yield* decodeProposal(row.proposal_json),
    status: row.status,
  };
});

export const savePendingProviderSwitch = Effect.fn("PendingProviderSwitch.save")(function* (
  plan: SwitchPlan,
) {
  const sql = yield* SqlClient.SqlClient;
  const proposal = yield* encodeProposal(plan.proposal);
  const rows = yield* sql<{ readonly plan_id: string }>`
    INSERT INTO pending_provider_switches (
      thread_id, plan_id, draft_fingerprint, history_revision, proposal_json, status
    )
    SELECT ${plan.threadId}, ${plan.planId}, ${plan.draftFingerprint},
      ${plan.historyRevision}, ${proposal}, 'awaiting_consent'
    FROM orchestration_v2_projection_threads
    WHERE thread_id = ${plan.threadId} AND deleted_at IS NULL
    ON CONFLICT (thread_id) DO UPDATE SET
      plan_id = excluded.plan_id,
      draft_fingerprint = excluded.draft_fingerprint,
      history_revision = excluded.history_revision,
      proposal_json = excluded.proposal_json
    WHERE pending_provider_switches.status = 'awaiting_consent'
      AND pending_provider_switches.plan_id <> excluded.plan_id
    RETURNING plan_id
  `;
  return rows.length > 0;
});

/**
 * Replaces the approved plan with its revision, only while that approval still awaits consent for
 * the same draft; a newer preview is never overwritten.
 */
export const revisePendingProviderSwitch = Effect.fn("PendingProviderSwitch.revise")(function* (
  approvedPlanId: string,
  revised: SwitchPlan,
) {
  const sql = yield* SqlClient.SqlClient;
  const proposal = yield* encodeProposal(revised.proposal);
  const rows = yield* sql<{ readonly plan_id: string }>`
    UPDATE pending_provider_switches SET
      plan_id = ${revised.planId},
      history_revision = ${revised.historyRevision},
      proposal_json = ${proposal}
    WHERE thread_id = ${revised.threadId} AND plan_id = ${approvedPlanId}
      AND plan_id <> ${revised.planId}
      AND draft_fingerprint = ${revised.draftFingerprint}
      AND status = 'awaiting_consent'
      AND EXISTS (
        SELECT 1 FROM orchestration_v2_projection_threads
        WHERE thread_id = ${revised.threadId} AND deleted_at IS NULL
      )
    RETURNING plan_id
  `;
  return rows.length > 0;
});

/** The caller reads the current history under the thread's dispatch lock. */
export const claimPendingProviderSwitch = Effect.fn("PendingProviderSwitch.claim")(function* (
  input: SwitchIdentity & {
    readonly draft: typeof draftSchema.Type;
    readonly historyRevision: string;
  },
) {
  const draftFingerprint = yield* fingerprintProviderSwitchDraft(input.draft);
  const saved = yield* readPendingProviderSwitch(input.threadId);
  if (
    saved?.status !== "awaiting_consent" ||
    saved.planId !== input.planId ||
    saved.draftFingerprint !== draftFingerprint ||
    saved.historyRevision !== input.historyRevision
  )
    return false;

  yield* validateDraftUploads(input.draft.attachments).pipe(
    Effect.tapError(() => cancelPendingProviderSwitch(input)),
  );
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly plan_id: string }>`
    UPDATE pending_provider_switches SET status = 'sending'
    WHERE thread_id = ${input.threadId}
      AND plan_id = ${input.planId}
      AND draft_fingerprint = ${draftFingerprint}
      AND history_revision = ${input.historyRevision}
      AND status = 'awaiting_consent'
      AND EXISTS (
        SELECT 1 FROM orchestration_v2_projection_threads
        WHERE thread_id = ${input.threadId} AND deleted_at IS NULL
      )
    RETURNING plan_id
  `;
  return rows.length > 0;
});

/** Call only after the provider definitively refused injection before changing history. */
export const reviseUnsupportedProviderSwitch = Effect.fn("PendingProviderSwitch.reviseUnsupported")(
  function* (original: SwitchBinding, revised: SwitchPlan) {
    if (
      revised.threadId !== original.threadId ||
      revised.planId === original.planId ||
      revised.draftFingerprint !== original.draftFingerprint ||
      revised.historyRevision !== original.historyRevision ||
      revised.proposal.route !== "inline"
    )
      return false;
    const sql = yield* SqlClient.SqlClient;
    const proposal = yield* encodeProposal(revised.proposal);
    const rows = yield* sql<{ readonly plan_id: string }>`
      UPDATE pending_provider_switches SET
        plan_id = ${revised.planId}, proposal_json = ${proposal}, status = 'awaiting_consent'
      WHERE thread_id = ${original.threadId} AND plan_id = ${original.planId}
        AND draft_fingerprint = ${original.draftFingerprint}
        AND history_revision = ${original.historyRevision} AND status = 'sending'
        AND json_extract(proposal_json, '$.route') = 'native'
        AND EXISTS (
          SELECT 1 FROM orchestration_v2_projection_threads
          WHERE thread_id = ${original.threadId} AND deleted_at IS NULL
        )
      RETURNING plan_id
    `;
    return rows.length > 0;
  },
);

export const cancelPendingProviderSwitch = Effect.fn("PendingProviderSwitch.cancel")(function* (
  identity: SwitchIdentity,
) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly plan_id: string }>`
    DELETE FROM pending_provider_switches
    WHERE thread_id = ${identity.threadId} AND plan_id = ${identity.planId}
      AND status = 'awaiting_consent'
    RETURNING plan_id
  `;
  return rows.length > 0;
});

/**
 * Consumes an approved proposal in the transaction that accepts its send, so a failed or replanned
 * commit leaves it awaiting consent rather than half claimed.
 */
export const consumeApprovedProviderSwitch = Effect.fn("PendingProviderSwitch.consumeApproved")(
  function* (identity: SwitchIdentity) {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ readonly plan_id: string }>`
      DELETE FROM pending_provider_switches
      WHERE thread_id = ${identity.threadId} AND plan_id = ${identity.planId}
        AND status = 'awaiting_consent'
      RETURNING plan_id
    `;
    return rows.length > 0;
  },
);

/** Requires confirmed completion or definitive proof that the attempt can be abandoned. */
export const finishPendingProviderSwitch = Effect.fn("PendingProviderSwitch.finish")(function* (
  identity: SwitchIdentity & { readonly outcome: "completed" | "definitively_abandoned" },
) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly plan_id: string }>`
    DELETE FROM pending_provider_switches
    WHERE thread_id = ${identity.threadId} AND plan_id = ${identity.planId}
      AND status = 'sending'
    RETURNING plan_id
  `;
  return rows.length > 0;
});
