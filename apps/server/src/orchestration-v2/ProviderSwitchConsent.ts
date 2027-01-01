import {
  OrchestrationV2ProviderSwitchProvisional,
  OrchestrationV2ProviderSwitchSizing,
  OrchestrationV2ProviderSwitchSource,
  type CommandId,
  type OrchestrationV2Command,
} from "@weave/contracts";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { planAttachmentClaim } from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import {
  AttachmentClaimError,
  attachmentIsPendingUpload,
  claimedAttachment,
  refuseForeignAttachments,
  withClaimedAttachments,
} from "./AttachmentClaims.ts";
import * as CommandReceiptStore from "./CommandReceiptStore.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import {
  fingerprintProviderSwitchDraft,
  readPendingProviderSwitch,
  revisePendingProviderSwitch,
  savePendingProviderSwitch,
} from "./PendingProviderSwitch.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderTurnStart from "./ProviderTurnStartService.ts";
import * as ThreadMessageIntake from "./ThreadMessageIntake.ts";

type SwitchCommand = Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>;
type PlannedSend = NonNullable<
  Effect.Success<ReturnType<Orchestrator.OrchestratorV2Shape["planProviderSwitch"]>>
>;

/** The approval no longer matches the thread or the send; nothing was written. */
export class ProviderSwitchConsentStaleError extends Schema.TaggedError<ProviderSwitchConsentStaleError>()(
  "ProviderSwitchConsentStaleError",
  {
    reason: Schema.Literals([
      "reservation",
      "draft",
      "no_switch",
      "uncertain_delivery",
      "not_approvable",
      "revision_not_saved",
      "coverage_changed",
    ]),
  },
) {
  override get message() {
    return "The approved switch is no longer current. Preview the switch again.";
  }
}

/**
 * Delivery would now send something other than what was approved; the revised plan awaits consent.
 * It carries the revised plan's sizing and review sample, which the saved revision does not keep.
 */
export class ProviderSwitchConsentRevisedError extends Schema.TaggedError<ProviderSwitchConsentRevisedError>()(
  "ProviderSwitchConsentRevisedError",
  {
    planId: Schema.String,
    sizing: OrchestrationV2ProviderSwitchSizing,
    provisional: Schema.Array(OrchestrationV2ProviderSwitchProvisional),
    sources: Schema.Array(OrchestrationV2ProviderSwitchSource),
  },
) {
  override get message() {
    return "The switch would carry different history than you approved. Review the revised coverage.";
  }
}

const isStale = Schema.is(ProviderSwitchConsentStaleError);
const isRevised = Schema.is(ProviderSwitchConsentRevisedError);
const isDispatchError = Schema.is(Orchestrator.OrchestratorDispatchError);
const isOrchestratorError = Schema.is(Orchestrator.OrchestratorV2Error);
const isOrchestratorRefusal = Schema.is(Orchestrator.ApprovedSwitchRefused);
const isCommitRefusal = Schema.is(EventSink.EventSinkProviderSwitchStaleError);

const plannedRun = (planned: PlannedSend) => {
  const run = planned.events.find((event) => event.type === "run.created");
  return run?.type === "run.created" ? run.payload : undefined;
};

/** The approval binds the exact send: its text, files, context, destination and carry. */
const draftFingerprint = (command: SwitchCommand, planned: PlannedSend | undefined) => {
  const target =
    (planned === undefined ? undefined : plannedRun(planned)?.modelSelection) ??
    command.modelSelection;
  return target === undefined
    ? Effect.succeed("")
    : fingerprintProviderSwitchDraft({
        text: command.text,
        attachments: command.attachments,
        ...(command.context === undefined ? {} : { context: command.context }),
        target,
        ...(command.contextCarry === undefined ? {} : { carry: command.contextCarry }),
        ...(command.contextCarryExplicit === undefined
          ? {}
          : { carryExplicit: command.contextCarryExplicit }),
        ...(command.runtimeMode === undefined ? {} : { runtimeMode: command.runtimeMode }),
        ...(command.manualContinuationOfRunId === undefined
          ? {}
          : { continuesRunId: command.manualContinuationOfRunId }),
      }).pipe(Effect.provide(Digest.layerWebCrypto));
};

/** The send as claiming its uploads will make it, so it is sized as it will be sent. */
export const asClaimed = Effect.fn("ProviderSwitchConsent.asClaimed")(function* (
  command: SwitchCommand,
) {
  const config = yield* ServerConfig.ServerConfig;
  // An unusable file refuses the send here, before any destination is prepared.
  yield* refuseForeignAttachments(command.threadId, command.attachments);
  const attachments = yield* Effect.forEach(command.attachments, (attachment) => {
    if (!attachmentIsPendingUpload(attachment)) return Effect.succeed(attachment);
    const claim = planAttachmentClaim({
      attachmentsDir: config.attachmentsDir,
      threadId: command.threadId,
      attachmentId: attachment.id,
    });
    return claim.ok
      ? Effect.succeed(claimedAttachment(attachment, claim.finalId))
      : Effect.fail(
          new AttachmentClaimError({
            message: `Attachment '${attachment.name}' cannot be sent: ${claim.reason}.`,
          }),
        );
  });
  return withClaimedAttachments(command, attachments);
});

const planFor = Effect.fn("ProviderSwitchConsent.planFor")(function* (
  threadId: SwitchCommand["threadId"],
  planId: string,
  planned: PlannedSend,
  inlineOnly = false,
) {
  const run = plannedRun(planned);
  if (run === undefined) return null;
  const turnStart = yield* ProviderTurnStart.ProviderTurnStartServiceV2;
  // The planned run names the destination, including a follow-up that omits its selection.
  const target = yield* (yield* ProviderAdapterRegistry.ProviderAdapterRegistryV2).get(
    run.modelSelection.instanceId,
  );
  const plan = yield* turnStart.planSwitch({
    threadId,
    planId,
    runId: planned.runId,
    planned: planned.events,
    // After the destination refused injected history, only the inline route remains.
    target:
      inlineOnly && target.switchPlanning !== undefined
        ? { ...target, switchPlanning: { ...target.switchPlanning, injectsHistory: false } }
        : target,
  });
  return plan.routes.length === 0 ? null : plan;
});

/**
 * Plans a switch send and, when its first route has a payload to approve, saves it as awaiting
 * consent bound to the send, the source history and the exact payload digest.
 */
export const proposeProviderSwitch = Effect.fn("ProviderSwitchConsent.propose")(function* (input: {
  readonly command: SwitchCommand;
  readonly planId: string;
}) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const planned = yield* orchestrator.planProviderSwitch(yield* asClaimed(input.command));
  if (planned === null) return { type: "no_switch" as const };
  const plan = yield* planFor(input.command.threadId, input.planId, planned);
  if (plan === null) return { type: "no_switch" as const };
  const [first] = plan.routes;
  if (first?.outcome !== "ready") return { type: "not_approvable" as const, plan };
  const saved = yield* savePendingProviderSwitch({
    threadId: input.command.threadId,
    planId: input.planId,
    draftFingerprint: yield* draftFingerprint(input.command, planned),
    historyRevision: plan.sourceDigest,
    proposal: { ...first.proposal, payloadDigest: first.payloadDigest },
  });
  return saved ? { type: "awaiting_consent" as const, plan } : { type: "not_saved" as const, plan };
});

/**
 * Whether an approved send failed before anything was recorded, so its claimed upload copies can
 * go. The commit writes the receipt with the events, so a failure that left none recorded nothing;
 * an unreadable receipt keeps the copies.
 */
export const approvalNotAccepted = (commandId: CommandId) => (error: unknown) =>
  isStale(error) ||
  isRevised(error) ||
  (isOrchestratorError(error) && ThreadMessageIntake.dispatchWasNotAccepted(error))
    ? Effect.succeed(true)
    : Effect.gen(function* () {
        const receipts = yield* CommandReceiptStore.CommandReceiptStoreV2;
        return Option.isNone(yield* receipts.getByCommandId(commandId));
      }).pipe(Effect.orElseSucceed(() => false));

/**
 * Sends an approved switch. Under the dispatch lock and before any write, the send must match the
 * approved draft and re-plan to the same route and digests; the commit consumes the approval.
 * Changed coverage saves a revised plan for fresh consent; nothing is retried.
 */
export const dispatchApprovedProviderSwitch = Effect.fn("ProviderSwitchConsent.dispatchApproved")(
  function* (input: {
    readonly command: SwitchCommand;
    readonly planId: string;
    readonly revisedPlanId: string;
  }) {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const sql = yield* SqlClient.SqlClient;
    const turnStart = yield* ProviderTurnStart.ProviderTurnStartServiceV2;
    const registry = yield* ProviderAdapterRegistry.ProviderAdapterRegistryV2;
    const { command } = input;
    const stale = (reason: ProviderSwitchConsentStaleError["reason"]) =>
      new Orchestrator.OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: new ProviderSwitchConsentStaleError({ reason }),
      });
    const verify = Effect.fn("ProviderSwitchConsent.verify")(
      function* (planned: PlannedSend) {
        const saved = yield* readPendingProviderSwitch(command.threadId);
        if (saved?.status !== "awaiting_consent" || saved.planId !== input.planId) {
          return yield* stale("reservation");
        }
        // The original send, before uploads were claimed, is what the user approved.
        if ((yield* draftFingerprint(command, planned)) !== saved.draftFingerprint) {
          return yield* stale("draft");
        }
        const plan = yield* planFor(command.threadId, input.planId, planned);
        const [first] = plan?.routes ?? [];
        if (plan === null || first === undefined) return yield* stale("no_switch");
        if (first.outcome === "uncertain_delivery") return yield* stale("uncertain_delivery");
        if (first.outcome !== "ready") return yield* stale("not_approvable");
        if (
          first.route === saved.proposal.route &&
          first.payloadDigest === saved.proposal.payloadDigest &&
          plan.sourceDigest === saved.historyRevision
        ) {
          // Native history goes out before the send only into a prepared destination, or into the
          // conversation the destination already has.
          if (first.route === "native" && adoption === undefined && !continuesNative) {
            return yield* stale("coverage_changed");
          }
          const binding = {
            planId: input.planId,
            carriedItemIds: saved.proposal.carriedItemIds,
            sourceDigest: plan.sourceDigest,
            payloadDigest: saved.proposal.payloadDigest,
          };
          return adoption === undefined ? { binding } : { binding, adoption };
        }
        const revised = yield* planFor(command.threadId, input.revisedPlanId, planned);
        const [revisedFirst] = revised?.routes ?? [];
        if (revised === null || revisedFirst?.outcome !== "ready") {
          return yield* stale("not_approvable");
        }
        const savedRevision = yield* revisePendingProviderSwitch(input.planId, {
          threadId: command.threadId,
          planId: input.revisedPlanId,
          draftFingerprint: saved.draftFingerprint,
          historyRevision: revised.sourceDigest,
          proposal: { ...revisedFirst.proposal, payloadDigest: revisedFirst.payloadDigest },
        });
        if (!savedRevision) return yield* stale("revision_not_saved");
        return yield* new Orchestrator.OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: new ProviderSwitchConsentRevisedError({
            planId: input.revisedPlanId,
            sizing: revised.sizing,
            provisional: revised.provisional,
            sources: revisedFirst.sources,
          }),
        });
      },
      (effect) =>
        effect.pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
          Effect.provideService(ProviderTurnStart.ProviderTurnStartServiceV2, turnStart),
          Effect.provideService(ProviderAdapterRegistry.ProviderAdapterRegistryV2, registry),
          Effect.mapError((cause) =>
            isDispatchError(cause)
              ? cause
              : new Orchestrator.OrchestratorDispatchError({
                  commandId: command.commandId,
                  commandType: command.type,
                  cause,
                }),
          ),
        ),
    );
    const dispatch = (send: SwitchCommand) =>
      orchestrator.dispatchApprovedProviderSwitch(send, { planId: input.planId, verify }).pipe(
        Effect.catchTags({
          OrchestratorDispatchError: (
            error,
          ): Effect.Effect<
            never,
            | ProviderSwitchConsentStaleError
            | ProviderSwitchConsentRevisedError
            | Orchestrator.OrchestratorDispatchError
          > =>
            isStale(error.cause) || isRevised(error.cause)
              ? Effect.fail(error.cause)
              : isOrchestratorRefusal(error.cause) || isCommitRefusal(error.cause)
                ? Effect.fail(new ProviderSwitchConsentStaleError({ reason: "reservation" }))
                : Effect.fail(error),
        }),
      );
    // A retry of an accepted send replays its receipt and claims nothing again.
    const receipt = yield* (yield* CommandReceiptStore.CommandReceiptStoreV2)
      .getByCommandId(command.commandId)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    if (Option.isSome(receipt)) return yield* dispatch(command);
    // Refuse a stale approval before claiming any upload; the lock re-checks it.
    const saved = yield* readPendingProviderSwitch(command.threadId);
    if (saved?.status !== "awaiting_consent" || saved.planId !== input.planId) {
      return yield* new ProviderSwitchConsentStaleError({ reason: "reservation" });
    }
    if (
      command.modelSelection !== undefined &&
      (yield* draftFingerprint(command, undefined)) !== saved.draftFingerprint
    ) {
      return yield* new ProviderSwitchConsentStaleError({ reason: "draft" });
    }
    // A native destination is prepared now, after approval and outside the dispatch lock, so
    // nothing is recorded until it took the approved history; the lock then re-checks the plan.
    let adoption: Orchestrator.ApprovedProviderSwitchAdoption | undefined;
    let continuesNative = false;
    let releasePrepared: Effect.Effect<void> = Effect.void;
    if (saved.proposal.route === "native") {
      const planned = yield* orchestrator.planProviderSwitch(yield* asClaimed(command));
      const plan =
        planned === null
          ? null
          : yield* planFor(command.threadId, input.planId, planned).pipe(
              Effect.provideService(ProviderTurnStart.ProviderTurnStartServiceV2, turnStart),
              Effect.provideService(ProviderAdapterRegistry.ProviderAdapterRegistryV2, registry),
            );
      const [first] = plan?.routes ?? [];
      // Nothing opens a destination for a draft other than the one approved.
      if (
        planned !== null &&
        (yield* draftFingerprint(command, planned)) !== saved.draftFingerprint
      ) {
        return yield* new ProviderSwitchConsentStaleError({ reason: "draft" });
      }
      // A native approval is never sent without the destination it was approved for.
      if (
        planned === null ||
        plan === null ||
        first?.outcome !== "ready" ||
        first.route !== "native" ||
        first.payloadDigest !== saved.proposal.payloadDigest ||
        plan.sourceDigest !== saved.historyRevision
      ) {
        return yield* new ProviderSwitchConsentStaleError({ reason: "coverage_changed" });
      }
      // A goal or compaction turn defers only inline delivery, so native history is still
      // delivered on this turn and is prepared like any other.
      const prepared = yield* turnStart.prepareApprovedSwitch({
        threadId: command.threadId,
        runId: planned.runId,
        planned: planned.events,
        approvedBudgetTokens: saved.proposal.historyBudgetTokens,
        approved: {
          planId: input.planId,
          carriedItemIds: saved.proposal.carriedItemIds,
          sourceDigest: plan.sourceDigest,
          payloadDigest: saved.proposal.payloadDigest,
        },
      });
      switch (prepared.type) {
        case "adopt":
          releasePrepared = prepared.release;
          adoption = {
            providerThread: prepared.providerThread,
            handoffs: prepared.handoffs,
            ...(prepared.carry === undefined ? {} : { carry: prepared.carry }),
            createdByPreparation: prepared.createdByPreparation,
            preparedRunId: prepared.preparedRunId,
          };
          break;
        case "existing_native":
          continuesNative = true;
          break;
        case "uncertain":
          return yield* new ProviderSwitchConsentStaleError({ reason: "uncertain_delivery" });
        case "mismatch":
          return yield* new ProviderSwitchConsentStaleError({ reason: "coverage_changed" });
        case "not_native":
        case "refused": {
          // Only inline remains: save that plan for fresh consent, bound to the same draft.
          const revised = yield* planFor(command.threadId, input.revisedPlanId, planned, true).pipe(
            Effect.provideService(ProviderTurnStart.ProviderTurnStartServiceV2, turnStart),
            Effect.provideService(ProviderAdapterRegistry.ProviderAdapterRegistryV2, registry),
          );
          const [revisedFirst] = revised?.routes ?? [];
          if (revised === null || revisedFirst?.outcome !== "ready") {
            return yield* new ProviderSwitchConsentStaleError({ reason: "not_approvable" });
          }
          const savedRevision = yield* revisePendingProviderSwitch(input.planId, {
            threadId: command.threadId,
            planId: input.revisedPlanId,
            draftFingerprint: saved.draftFingerprint,
            historyRevision: revised.sourceDigest,
            proposal: { ...revisedFirst.proposal, payloadDigest: revisedFirst.payloadDigest },
          });
          if (!savedRevision) {
            return yield* new ProviderSwitchConsentStaleError({ reason: "revision_not_saved" });
          }
          return yield* new ProviderSwitchConsentRevisedError({
            planId: input.revisedPlanId,
            sizing: revised.sizing,
            provisional: revised.provisional,
            sources: revisedFirst.sources,
          });
        }
      }
    }
    // Uploads are claimed as any send claims them; a refused approval releases the copies only.
    return yield* ThreadMessageIntake.dispatchClaimingUploads(
      command,
      (claimed) => dispatch(claimed.type === "message.dispatch" ? claimed : command),
      approvalNotAccepted(command.commandId),
    ).pipe(
      // A destination prepared for a send that was never recorded is let go again.
      Effect.tapError((error) =>
        Effect.when(releasePrepared, approvalNotAccepted(command.commandId)(error)),
      ),
    );
  },
);
